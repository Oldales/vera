import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { runWithApiKeys, repoRoot } from "../repo.mjs";
import { SEARCH_MODULES, moduleScript, recoScript } from "../../module-script.mjs";

const watchSrc = moduleScript(["vera/reco/watch.js"]);
const searchSrc = moduleScript(SEARCH_MODULES);
// vera/reco/*, wired as the plugin wires them; veraAi is left out (undefined), as these tests ran before.
const combinedSrc = `${watchSrc}\n${searchSrc}\n${recoScript()}\n({ veraWatch, veraSearch, reco: { taste: veraTaste, signals: veraSignals, recs: veraRecs, tags: veraTags, billboard: veraBillboardPool, moreLike: veraMoreLike, moods: veraMood } })`;

const DAY = 86400000;

function makeHarness({
  key = "tmdb-key",
  aiKey = "",
  viewer = { id: "a", stremioId: "p1" },
  history = [],
  hidden = [],
  library = [],
  addons = [],
  fetchImpl = null,
  extra = {},
} = {}) {
  const storage = new Map();
  const storeData = {};
  if (hidden.length) storeData[`${viewer.id}:hidden`] = hidden;
  let curViewer = viewer;
  const ctx = {
    URL,
    Date,
    Math,
    JSON,
    Promise,
    Number,
    Set,
    Map,
    Array,
    Object,
    String,
    RegExp,
    Symbol,
    AbortSignal,
    setTimeout,
    clearTimeout,
    settings: { tmdbKey: key, veraOpenRouterKey: aiKey, watchStats: false },
    stats: { device: () => "dev1" },
    localStorage: {
      getItem: (k) => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, String(v)),
      removeItem: (k) => storage.delete(k),
    },
    store: {
      data: storeData,
      get: (k, d) => (Object.prototype.hasOwnProperty.call(storeData, k) ? storeData[k] : d),
      set: (k, v) => { storeData[k] = v; },
    },
    viewers: {
      current: () => curViewer,
      key: (k) => `${curViewer.id}:${k}`,
    },
    forYou: {
      history: () => history,
    },
    viewerLibrary: {
      raw: () => new Map(library.map((i) => [i._id, i])),
      mine: () => true,
      on: () => false,
    },
    viewerProgress: {
      apply: () => true,
    },
    api: {
      phone: {
        veraKeep: async (items) => items,
        veraVerdict: () => true,
      },
    },
    core: () => ({
      getState: async () => ({ profile: { addons } }),
    }),
    veraAi: undefined,
    fetch: fetchImpl || (async () => { throw new Error("unexpected fetch"); }),
    ...extra,
  };
  const { veraWatch, veraSearch, reco } = runWithApiKeys(combinedSrc, ctx);
  return {
    p: veraSearch,
    reco,
    watch: veraWatch,
    storage,
    storeData,
    setViewer: (v) => { curViewer = v; },
  };
}

test("vera/reco/taste.js helpers match canonical formulas and tasteSnapshot() parity", () => {
  const now = Date.UTC(2026, 5, 1, 12, 0, 0);
  const iso = (daysAgo) => new Date(now - daysAgo * DAY).toISOString();

  const history = [
    { _id: "tt1", type: "movie", name: "Finished Anime", state: { lastWatched: iso(10), timesWatched: 1, duration: 6000, overallTimeWatched: 6000 } },
    { _id: "tt2", type: "movie", name: "Dropped Film", state: { lastWatched: iso(5), timesWatched: 0, flaggedWatched: false, duration: 6000, overallTimeWatched: 100 } },
    { _id: "tt3", type: "movie", name: "Too Fresh Drop", state: { lastWatched: iso(1), timesWatched: 0, flaggedWatched: false, duration: 6000, overallTimeWatched: 100 } },
    { _id: "tt4", type: "series", name: "Saved Series", _mtime: iso(20), state: {} },
  ];
  const hidden = [{ key: "movie:tt9", name: "Hidden One", at: now - 1000 }];

  const { p, reco, storage } = makeHarness({ history, hidden });
  storage.set("vera.forYouTmdb", JSON.stringify({
    v: 4,
    ids: {
      tt1: [1001, [16, 18], "ja"],
      tt2: [1002, [27], "en"],
      tt4: [1004, [16], "ja"],
    },
    recs: {},
    imdb: {},
    disc: {},
  }));

  // 1. Constants & time/age helpers
  assert.equal(reco.taste.TASTE_SAVED_WEIGHT, 0.45);
  assert.equal(reco.taste.tasteTime(iso(10)), now - 10 * DAY);
  assert.equal(reco.taste.tasteTime("not-a-date"), 0);
  assert.equal(reco.taste.tasteTime(null), Date.parse(0) || 0);
  assert.equal(reco.taste.tasteAgeDays(iso(10), now), 10);
  assert.equal(reco.taste.tasteAgeDays(new Date(now + 5 * DAY).toISOString(), now), 0, "future timestamp clamps to 0");
  assert.equal(reco.taste.tasteSavedAgeDays({ _mtime: iso(20), _ctime: iso(40) }, now), 20);
  assert.equal(reco.taste.tasteSavedAgeDays({ _ctime: iso(15) }, now), 15);
  assert.equal(reco.taste.tasteSavedAgeDays({ mtime: iso(12) }, now), 12);
  assert.equal(reco.taste.tasteSavedAgeDays({ ctime: iso(8) }, now), 8);
  assert.equal(reco.taste.tasteSavedAgeDays({ _mtime: "invalid" }, now), 30);

  // 2. Weight decay
  assert.equal(reco.taste.tasteWeight(1, 200), 0.5);
  assert.equal(reco.taste.tasteWeight(1, 180, 180), 0.5);
  assert.equal(reco.taste.tasteWeight(0.45, 0, 200), 0.45);

  // 3. Dropped predicate
  assert.equal(reco.taste.tasteIsDropped(history[1], 0, 5), true);
  assert.equal(reco.taste.tasteIsDropped(history[1], 0.2, 5), false, "engaged > 0 is not dropped");
  assert.equal(reco.taste.tasteIsDropped(history[2], 0, 1), false, "< 2 days old is not dropped");
  assert.equal(reco.taste.tasteIsDropped({ ...history[1], name: "" }, 0, 5), false, "missing name is not dropped");
  assert.equal(reco.taste.tasteIsDropped({ ...history[1], state: { ...history[1].state, flaggedWatched: true } }, 0, 5), false);
  assert.equal(reco.taste.tasteIsDropped({ ...history[1], state: { ...history[1].state, timesWatched: 1 } }, 0, 5), false);
  assert.equal(reco.taste.tasteIsDropped({ ...history[1], state: { ...history[1].state, duration: 0 } }, 0, 5), false);
  assert.equal(reco.taste.tasteIsDropped({ ...history[1], state: { ...history[1].state, overallTimeWatched: 0 } }, 0, 5), false);

  // 4. Signal lists
  const signals = {
    tt10: { name: "Dwelt Newer", dwellMs: 9000, openAt: 200, opens: 1, seen: 1, seenAt: 100 },
    tt11: { name: "Dwelt Older", dwellMs: 5000, openAt: 100, opens: 1, seen: 1, seenAt: 50 },
    tt12: { name: "Quick Bounce", dwellMs: 1200, openAt: 300, opens: 1, seen: 1, seenAt: 100 },
    tt13: { name: "Ignored Four Times", dwellMs: 0, openAt: 0, opens: 0, seen: 4, seenAt: 400 },
    tt14: { name: "Ignored Three Times", dwellMs: 0, openAt: 0, opens: 0, seen: 3, seenAt: 500 },
    tt15: { name: "Excluded Title", dwellMs: 9000, openAt: 999, opens: 1, seen: 5, seenAt: 999 },
    tt16: { dwellMs: 9000, openAt: 999 }, // unnamed
  };
  const lists = reco.taste.tasteSignalLists(signals, new Set(["tt15"]), 12);
  assert.deepEqual([...lists.interested], ["Dwelt Newer", "Dwelt Older"]);
  assert.deepEqual([...lists.passedOver], ["Ignored Four Times", "Quick Bounce"]);
  assert.deepEqual([...reco.taste.tasteSignalLists(signals, new Set(["tt15"]), 1).interested], ["Dwelt Newer"]);

  // 5. Top non-English language detection
  assert.equal(reco.taste.tasteTopNonEn(new Map([["en", 80], ["ja", 15], ["ko", 5]]), 100, 0.15), "ja");
  assert.equal(reco.taste.tasteTopNonEn(new Map([["en", 86], ["ja", 14]]), 100, 0.15), null);
  assert.equal(reco.taste.tasteTopNonEn(new Map([["en", 100]]), 100, 0.15), null);
  assert.equal(reco.taste.tasteTopNonEn({ en: 50, ko: 50 }, 100, 0.15), "ko");
  assert.equal(reco.taste.tasteTopNonEn(new Map([["ja", 10]]), 0, 0.15), null);

  // 6. tasteSnapshot() parity using the shared helpers
  reco.signals.forYouSignalsFor = () => signals;
  const snap = reco.recs.tasteSnapshot("a", now);
  assert.deepEqual(Array.from(snap.watched, (w) => w.imdbId), ["tt1"]);
  assert.deepEqual(Array.from(snap.saved, (s) => s.imdbId), ["tt4"]);
  assert.deepEqual([...snap.dropped], ["Dropped Film"]);
  assert.deepEqual([...snap.hidden], ["Hidden One"]);
  assert.deepEqual([...snap.explored], ["Excluded Title", "Dwelt Newer", "Dwelt Older"]);
  assert.deepEqual([...snap.passedOver], ["Ignored Four Times", "Quick Bounce"]);
  const expectedMovieW = reco.taste.tasteWeight(1, 10, 200);
  const expectedSeriesW = reco.taste.tasteWeight(0.45, 20, 200);
  assert.ok(Math.abs(snap.movieShare - expectedMovieW / (expectedMovieW + expectedSeriesW)) < 1e-12);
});

test("Fresh score-once uses l.scored (original TMDB rank and multi-seed consensus, not reordered rank)", async () => {
  const { p, reco } = makeHarness();
  const now = Date.now();
  const ago = (d) => new Date(now - d * DAY).toISOString();
  const recentDate = new Date(now - 20 * DAY).toISOString().slice(0, 10);
  const oldDate = new Date(now - 400 * DAY).toISOString().slice(0, 10);

  // Seed 1 (tt1) and Seed 2 (tt2) both Drama (18), English.
  // Candidate 102 (A): original rank 1 in Seed 1 AND consensus in Seed 2 (hits=2 -> 1.35x), moderate rating (6.5, pop 10).
  // Candidate 103 (B): original rank 12 in Seed 1 only (hits=1 -> 1.0x), higher rating (8.0, pop 50).
  // Ten low-quality off-taste old fillers sit at ranks 2..11 of Seed 1 so A lands at reordered rank 1 and B at reordered rank 2.
  // Old double-scoring on l.list would score B (qB/5) > A (qA/4); score-once using l.scored scores A (qA*1.35/4) > B (qB/15)!
  const filler = Array.from({ length: 10 }, (_, idx) => ({
    id: 300 + idx,
    title: `Old Filler ${idx}`,
    genre_ids: [27],
    original_language: "fr",
    release_date: oldDate,
    vote_average: 5.0,
    vote_count: 50,
    popularity: 1,
    poster_path: `/f${idx}.jpg`,
  }));

  p.get = async (path) => {
    if (path === "find/tt1") return { movie_results: [{ id: 1, genre_ids: [18], original_language: "en" }] };
    if (path === "find/tt2") return { movie_results: [{ id: 2, genre_ids: [18], original_language: "en" }] };
    if (path === "movie/1/recommendations") {
      return {
        results: [
          { id: 100, title: "Aurora Classic", genre_ids: [18], original_language: "en", release_date: oldDate, vote_average: 9.0, vote_count: 5000, popularity: 500, poster_path: "/100.jpg" },
          { id: 102, title: "Recent Consensus Rank 1", genre_ids: [18], original_language: "en", release_date: recentDate, vote_average: 6.5, vote_count: 300, popularity: 10, poster_path: "/102.jpg" },
          ...filler,
          { id: 103, title: "Recent Deep Rank 12", genre_ids: [18], original_language: "en", release_date: recentDate, vote_average: 8.0, vote_count: 300, popularity: 50, poster_path: "/103.jpg" },
        ],
      };
    }
    if (path === "movie/2/recommendations") {
      return {
        results: [
          { id: 200, title: "Solstice Classic", genre_ids: [18], original_language: "en", release_date: oldDate, vote_average: 9.0, vote_count: 5000, popularity: 500, poster_path: "/200.jpg" },
          { id: 102, title: "Recent Consensus Rank 1", genre_ids: [18], original_language: "en", release_date: recentDate, vote_average: 6.5, vote_count: 300, popularity: 10, poster_path: "/102.jpg" },
        ],
      };
    }
    if (path === "discover/movie") return { results: [] };
    const m = path.match(/^movie\/(\d+)\/external_ids$/);
    if (m) return { imdb_id: `tt${m[1]}` };
    throw new Error(`unexpected ${path}`);
  };

  const lib = [
    { _id: "tt1", type: "movie", name: "Seed One", state: { lastWatched: ago(2), timesWatched: 1, duration: 6000, overallTimeWatched: 6000 } },
    { _id: "tt2", type: "movie", name: "Seed Two", state: { lastWatched: ago(4), timesWatched: 1, duration: 6000, overallTimeWatched: 6000 } },
  ];

  // max=2 fills `list` with the two top old titles (tt100, tt200) so tt102 & tt103 both compete in `fresh`
  const res = await reco.recs.forYou(lib, [], 2, 10);
  assert.deepEqual(Array.from(res.list, (x) => x._id), ["tt100", "tt200"]);
  assert.deepEqual(Array.from(res.fresh, (x) => x._id), ["tt102", "tt103"], "original rank + consensus beats deep-rank higher-rating pick in Fresh");
});

test("Fresh requests non-English language slice iff share >= 15%, uses TV vote floor 3 vs movie 10, and caches under new/<kind>/lang:<lg>/<since>", async () => {
  const now = Date.now();
  const ago = (d) => new Date(now - d * DAY).toISOString();
  const recentDate = new Date(now - 15 * DAY).toISOString().slice(0, 10);
  const oldDate = new Date(now - 400 * DAY).toISOString().slice(0, 10);

  // Case A: Japanese share = 100% (>= 15%) for both movie and series
  {
    const { p, reco, storage } = makeHarness();
    const discoverCalls = [];
    p.get = async (path, params = {}) => {
      if (path === "find/tt1") return { movie_results: [{ id: 1, genre_ids: [16], original_language: "ja" }] };
      if (path === "find/tt2") return { tv_results: [{ id: 2, genre_ids: [16], original_language: "ja" }] };
      if (path === "movie/1/recommendations") return { results: [{ id: 101, title: "Old Anime Movie", genre_ids: [16], original_language: "ja", release_date: oldDate, vote_average: 8, vote_count: 500, popularity: 50 }] };
      if (path === "tv/2/recommendations") return { results: [{ id: 201, title: "Old Anime Series", genre_ids: [16], original_language: "ja", first_air_date: oldDate, vote_average: 8, vote_count: 500, popularity: 50 }] };
      if (path === "discover/movie" || path === "discover/tv") {
        discoverCalls.push({ path, params });
        if (params.with_original_language === "ja") {
          return {
            results: [
              path === "discover/movie"
                ? { id: 601, title: "New JP Film", genre_ids: [18], original_language: "ja", release_date: recentDate, vote_average: 8, vote_count: 20, popularity: 40 }
                : { id: 701, title: "New JP Show", genre_ids: [18], original_language: "ja", first_air_date: recentDate, vote_average: 8, vote_count: 5, popularity: 40 },
            ],
          };
        }
        return { results: [] };
      }
      const m = path.match(/^(movie|tv)\/(\d+)\/external_ids$/);
      if (m) return { imdb_id: `tt${m[2]}` };
      throw new Error(`unexpected ${path}`);
    };

    const lib = [
      { _id: "tt1", type: "movie", name: "JP Film", state: { lastWatched: ago(2), timesWatched: 1, duration: 6000, overallTimeWatched: 6000 } },
      { _id: "tt2", type: "series", name: "JP Show", state: { lastWatched: ago(2), timesWatched: 5, duration: 1500, overallTimeWatched: 7500 } },
    ];
    const res = await reco.recs.forYou(lib, [], 10, 10);

    const movieGenre = discoverCalls.find((c) => c.path === "discover/movie" && c.params.with_genres === 16 && c.params["primary_release_date.gte"]);
    const movieLang = discoverCalls.find((c) => c.path === "discover/movie" && c.params.with_original_language === "ja" && c.params["primary_release_date.gte"]);
    const tvGenre = discoverCalls.find((c) => c.path === "discover/tv" && c.params.with_genres === 16 && c.params["first_air_date.gte"]);
    const tvLang = discoverCalls.find((c) => c.path === "discover/tv" && c.params.with_original_language === "ja" && c.params["first_air_date.gte"]);

    assert.ok(movieGenre && movieGenre.params["vote_count.gte"] === 10, "movie genre discover uses vote floor 10");
    assert.ok(movieLang && movieLang.params["vote_count.gte"] === 10, "movie lang discover uses vote floor 10");
    assert.ok(tvGenre && tvGenre.params["vote_count.gte"] === 3, "TV genre discover uses vote floor 3");
    assert.ok(tvLang && tvLang.params["vote_count.gte"] === 3, "TV lang discover uses vote floor 3");

    const freshIds = res.fresh.map((x) => x._id);
    assert.ok(freshIds.includes("tt601"), "non-English movie slice contributes to Fresh");
    assert.ok(freshIds.includes("tt701"), "non-English TV slice contributes to Fresh");

    const mem = JSON.parse(storage.get("vera.forYouTmdb"));
    const since = new Date(Date.now() - 150 * DAY).toISOString().slice(0, 10);
    assert.ok(`movie/16/${since}/v10` in mem.disc, "caches movie genre slice with vote floor v10");
    assert.ok(`tv/16/${since}/v3` in mem.disc, "caches TV genre slice with vote floor v3");
    assert.ok(`new/movie/lang:ja/${since}/v10` in mem.disc, "caches movie lang slice under new/movie/lang:ja/<since>/v10");
    assert.ok(`new/tv/lang:ja/${since}/v3` in mem.disc, "caches TV lang slice under new/tv/lang:ja/<since>/v3");
  }

  // Case B: Non-English share < 15% (1 ja vs 9 en = 10%) -> NO language discover slice
  {
    const { p, reco, storage } = makeHarness();
    const discoverCalls = [];
    p.get = async (path, params = {}) => {
      const fm = path.match(/^find\/tt(\d+)$/);
      if (fm) {
        const n = Number(fm[1]);
        return { movie_results: [{ id: n, genre_ids: [18], original_language: n === 10 ? "ja" : "en" }] };
      }
      const rm = path.match(/^movie\/(\d+)\/recommendations$/);
      if (rm) return { results: [{ id: 100 + Number(rm[1]), title: `Rec ${rm[1]}`, genre_ids: [18], original_language: "en", release_date: oldDate, vote_average: 8, vote_count: 500, popularity: 50 }] };
      if (path === "discover/movie") {
        discoverCalls.push(params);
        return { results: [] };
      }
      const em = path.match(/^movie\/(\d+)\/external_ids$/);
      if (em) return { imdb_id: `tt${em[1]}` };
      throw new Error(`unexpected ${path}`);
    };

    const lib = Array.from({ length: 10 }, (_, idx) => ({
      _id: `tt${idx + 1}`,
      type: "movie",
      name: `Movie ${idx + 1}`,
      state: { lastWatched: ago(5), timesWatched: 1, duration: 6000, overallTimeWatched: 6000 },
    }));
    await reco.recs.forYou(lib, [], 10, 10);

    assert.equal(discoverCalls.some((q) => "with_original_language" in q), false, "no language discover slice when non-En share < 15%");
    const mem = JSON.parse(storage.get("vera.forYouTmdb"));
    assert.equal(Object.keys(mem.disc).some((k) => k.startsWith("new/movie/lang:")), false);
  }
});

test("Mid-flight cancellation via still stops further batches, skips forYouRerank, and writes no caches or warmers", async () => {
  const { p, reco, storage } = makeHarness({ aiKey: "sk-or-test" });
  const now = Date.now();
  const ago = (d) => new Date(now - d * DAY).toISOString();

  let alive = true;
  let recCalls = 0;
  let rerankCalls = 0;
  let saveTagCalls = 0;
  let warmTagCalls = 0;

  reco.recs.forYouRerank = async () => { rerankCalls++; return true; };
  const origSaveTags = reco.tags.saveTags.bind(p);
  reco.tags.saveTags = (...args) => { saveTagCalls++; return origSaveTags(...args); };
  reco.tags.warm = () => { warmTagCalls++; };

  p.get = async (path) => {
    const fm = path.match(/^find\/tt(\d+)$/);
    if (fm) {
      const n = Number(fm[1]);
      return { movie_results: [{ id: n, genre_ids: [18], original_language: "en" }] };
    }
    const rm = path.match(/^movie\/(\d+)\/recommendations$/);
    if (rm) {
      recCalls++;
      // Flip still() to false during the first batch of 6 recommendations
      if (recCalls >= 6) alive = false;
      return {
        results: [
          { id: 1000 + Number(rm[1]), title: `Rec ${rm[1]}`, genre_ids: [18], original_language: "en", release_date: "2024-01-01", vote_average: 8, vote_count: 500, popularity: 50 },
        ],
      };
    }
    throw new Error(`unexpected call after cancellation: ${path}`);
  };

  // 10 movies -> 2 batches of 6 in `each(seeds, ...)`
  const lib = Array.from({ length: 10 }, (_, idx) => ({
    _id: `tt${idx + 1}`,
    type: "movie",
    name: `Seed ${idx + 1}`,
    state: { lastWatched: ago(idx + 1), timesWatched: 1, duration: 6000, overallTimeWatched: 6000 },
  }));

  const res = await reco.recs.forYou(lib, [], 30, 20, [], () => alive);
  assert.equal(res, null, "cancelled run returns null");
  assert.equal(recCalls, 6, "stops after first batch of 6 recommendations; second batch never starts");
  assert.equal(rerankCalls, 0, "never calls forYouRerank after cancellation");
  assert.equal(saveTagCalls, 0, "never saves For You tags after cancellation");
  assert.equal(warmTagCalls, 0, "never starts warmForYouTags after cancellation");
  assert.equal(storage.has("vera.forYouTmdb"), false, "never writes vera.forYouTmdb after cancellation");
  assert.equal(storage.has("vera.forYouTags"), false, "never writes vera.forYouTags after cancellation");
});

test("metaItem, catalogPage, and catalogSides preserve query tokens and strip manifest.json & hash", async () => {
  const fetched = [];
  const tokenAddon = {
    transportUrl: "https://addon.example/manifest.json?token=abc#frag",
    manifest: {
      resources: ["meta", "catalog"],
      types: ["movie", "series"],
      catalogs: [
        { id: "top", type: "movie", extra: [{ name: "skip" }] },
        { id: "top", type: "series", extra: [{ name: "skip" }] },
      ],
    },
  };
  const badProtoAddon = {
    transportUrl: "javascript:alert(1)",
    manifest: { resources: ["meta"], types: ["movie"] },
  };

  const { p, reco } = makeHarness({
    addons: [badProtoAddon, tokenAddon],
    fetchImpl: async (url) => {
      fetched.push(url);
      if (url.includes("/meta/")) return { ok: true, json: async () => ({ meta: { id: "tt1234567", type: "movie", name: "Token Film" } }) };
      if (url.includes("/catalog/")) return { ok: true, json: async () => ({ metas: [{ id: "tt1", type: "movie", name: "Cat Item" }] }) };
      throw new Error(`unexpected ${url}`);
    },
  });

  // 1. metaItem fallback URL builder preserves ?token=abc, strips /manifest.json & #frag, skips non-http(s)
  const meta = await p.metaItem("movie", "tt1234567", Date.now() + 5000);
  assert.equal(meta?.name, "Token Film");
  assert.deepEqual(fetched, ["https://addon.example/meta/movie/tt1234567.json?token=abc"]);

  // 2. metaItem delegates to metadataSource.url when available
  const delegated = [];
  const { p: pWithMetaSrc } = makeHarness({
    addons: [tokenAddon],
    extra: {
      metadataSource: {
        url: (a, res, type, id) => {
          delegated.push([a.transportUrl, res, type, id]);
          return `https://addon.example/${res}/${type}/${id}.json?token=abc`;
        },
      },
    },
    fetchImpl: async (url) => {
      fetched.push(url);
      return { ok: true, json: async () => ({ meta: { id: "tt7654321", type: "movie", name: "Delegated" } }) };
    },
  });
  const meta2 = await pWithMetaSrc.metaItem("movie", "tt7654321", Date.now() + 5000);
  assert.equal(meta2?.name, "Delegated");
  assert.equal(delegated.length, 1);
  assert.equal(fetched.at(-1), "https://addon.example/meta/movie/tt7654321.json?token=abc");

  // 3. catalogPage preserves ?token=abc, strips /manifest.json & #frag, rejects non-http(s)
  fetched.length = 0;
  const page = await p.catalogPage(
    { key: "https://addon.example/manifest.json?token=abc#frag|movie|top", paging: true, genres: [] },
    { genres: {} },
    1,
    "a",
  );
  assert.equal(page.items.length, 1);
  assert.deepEqual(fetched, ["https://addon.example/catalog/movie/top/skip=0.json?token=abc"]);
  await assert.rejects(
    () => p.catalogPage({ key: "file:///manifest.json|movie|top", paging: false, genres: [] }, { genres: {} }, 1, "a"),
    /Catalog could not be reached/,
  );

  // 4. catalogSides matches normalized URLs with query tokens and separates different tokens
  const catalogs = [
    { key: "https://addon.example/manifest.json?token=abc|movie|top" },
    { key: "https://addon.example/manifest.json?token=abc|series|top" },
    { key: "https://addon.example/manifest.json?token=other|series|top" },
  ];
  for (const rowKey of [
    "https://addon.example/manifest.json?token=abc#frag|movie|top",
    "https://addon.example/?token=abc|movie|top",
    "https://addon.example?token=abc|movie|top",
  ]) {
    const sides = p.catalogSides(catalogs, rowKey);
    assert.deepEqual([...sides.types], ["all", "movie", "series"], `matches both sides for ${rowKey}`);
    assert.equal(sides.movie.key, catalogs[0].key);
    assert.equal(sides.series.key, catalogs[1].key);
  }
  const otherSides = p.catalogSides(catalogs, "https://addon.example/?token=other|series|top");
  assert.deepEqual([...otherSides.types], ["series"]);
  assert.equal(otherSides.movie, null);
  assert.equal(otherSides.series.key, catalogs[2].key);
});

test("spotlight hides watched titles when hideWatched is true and keeps them when false", async () => {
  const watchedSeries = { _id: "tt4", type: "series", state: { timesWatched: 1, flaggedWatched: true } };
  const { p, reco, watch } = makeHarness({
    library: [
      { _id: "tt1", type: "movie", state: { timesWatched: 1, flaggedWatched: true } },
      watchedSeries,
    ],
  });
  // Whole-series mark via veraWatch (REV 122: series needs a whole-series mark or all-episode bitfield to be watched)
  watch.mark("tt4", true, { _id: "tt4", type: "series", state: { timesWatched: 0 } });

  p.get = async (path) => {
    if (path === "discover/movie") {
      return {
        results: [
          { id: 1, title: "Watched Movie", poster_path: "/p1.jpg", backdrop_path: "/b1.jpg", vote_average: 8 },
          { id: 2, title: "Unwatched Movie A", poster_path: "/p2.jpg", backdrop_path: "/b2.jpg", vote_average: 8 },
          { id: 3, title: "Unwatched Movie B", poster_path: "/p3.jpg", backdrop_path: "/b3.jpg", vote_average: 8 },
        ],
      };
    }
    if (path === "discover/tv") {
      return {
        results: [
          { id: 4, name: "Watched Series", poster_path: "/p4.jpg", backdrop_path: "/b4.jpg", vote_average: 8 },
          { id: 5, name: "Unwatched Series", poster_path: "/p5.jpg", backdrop_path: "/b5.jpg", vote_average: 8 },
        ],
      };
    }
    const m = path.match(/^(movie|tv)\/(\d+)\/external_ids$/);
    if (m) return { imdb_id: `tt${m[2]}` };
    throw new Error(`unexpected ${path}`);
  };

  const keptAll = await p.spotlight({ type: "movie", hideWatched: false }, 6);
  assert.deepEqual(Array.from(keptAll.items, (x) => x.id), ["tt1", "tt2", "tt3"]);

  const hiddenWatched = await p.spotlight({ type: "movie", hideWatched: true }, 6);
  assert.deepEqual(Array.from(hiddenWatched.items, (x) => x.id), ["tt2", "tt3"]);

  const hiddenAllType = await p.spotlight({ type: "all", hideWatched: true }, 6);
  assert.deepEqual(Array.from(hiddenAllType.items, (x) => x.id), ["tt2", "tt5", "tt3"]);
});

test("AI-off forYou().list is deterministic across modular & synced builds, ranks on-taste gems above off-taste picks, and emits provenance reasons", async () => {
  const pluginSrc = readFileSync(join(repoRoot, "dxbi.plugin.js"), "utf8");
  const a = pluginSrc.indexOf("  const veraWatch = {");
  const b = pluginSrc.indexOf("\n  const api = {", a);
  assert.ok(a >= 0 && b > a);

  // RecSys v3 golden: "From older" (on-taste Animation gem) outranks "Off taste" (English Horror), with provenance reasons
  const EXPECTED_V3 = {
    name: "Recent anime film and Saved movie",
    ids: ["tt102", "tt401", "tt501", "tt201", "tt101"],
  };

  const now = Date.UTC(2026, 6, 1, 12, 0, 0);
  const ago = (d) => new Date(now - d * DAY).toISOString();
  const lib = [
    { _id: "tt1", type: "movie", name: "Recent anime film", state: { lastWatched: ago(2), timesWatched: 1, duration: 6000000, overallTimeWatched: 6000000 } },
    { _id: "tt2", type: "movie", name: "Older anime film", state: { lastWatched: ago(300), timesWatched: 1, duration: 6000000, overallTimeWatched: 6000000 } },
    { _id: "tt3", type: "movie", name: "Dropped film", state: { lastWatched: ago(5), timesWatched: 0, duration: 6000000, overallTimeWatched: 60000 } },
    { _id: "tt4", type: "series", name: "Anime series", state: { lastWatched: ago(5), timesWatched: 6, duration: 1400000, overallTimeWatched: 9000000 } },
    { _id: "tt5", type: "movie", name: "Saved movie", _mtime: ago(15), state: {} },
  ];
  const mockGet = async (path) => {
    const map = {
      "find/tt1": { movie_results: [{ id: 1, genre_ids: [16], original_language: "ja" }] },
      "find/tt2": { movie_results: [{ id: 2, genre_ids: [16], original_language: "ja" }] },
      "find/tt3": { movie_results: [{ id: 3, genre_ids: [35], original_language: "en" }] },
      "find/tt4": { tv_results: [{ id: 4, genre_ids: [16, 10765], original_language: "ja" }] },
      "find/tt5": { movie_results: [{ id: 5, genre_ids: [16, 18], original_language: "ja" }] },
      "movie/1/recommendations": { results: [{ id: 101, title: "Off taste", genre_ids: [27], original_language: "en", release_date: "2020-01-01", poster_path: "/101.jpg", vote_average: 7, vote_count: 400, popularity: 30 }, { id: 102, title: "Anime pick", genre_ids: [16], original_language: "ja", release_date: "2020-01-01", poster_path: "/102.jpg", vote_average: 8.2, vote_count: 800, popularity: 50 }] },
      "movie/2/recommendations": { results: [{ id: 201, title: "From older", genre_ids: [16], original_language: "ja", release_date: "2019-01-01", poster_path: "/201.jpg", vote_average: 7.8, vote_count: 500, popularity: 25 }, { id: 102, title: "Anime pick", genre_ids: [16], original_language: "ja", release_date: "2020-01-01", poster_path: "/102.jpg", vote_average: 8.2, vote_count: 800, popularity: 50 }] },
      "movie/5/recommendations": { results: [{ id: 501, title: "From saved", genre_ids: [16, 18], original_language: "ja", release_date: "2021-01-01", poster_path: "/501.jpg", vote_average: 8.0, vote_count: 600, popularity: 40 }] },
      "tv/4/recommendations": { results: [{ id: 401, name: "Series pick", genre_ids: [16], original_language: "ja", first_air_date: "2020-01-01", poster_path: "/401.jpg", vote_average: 8.4, vote_count: 700, popularity: 60 }] },
      "discover/movie": { results: [] },
      "discover/tv": { results: [] },
    };
    if (path in map) return map[path];
    const m = path.match(/^(movie|tv)\/(\d+)\/external_ids$/);
    if (m) return { imdb_id: `tt${m[2]}` };
    throw new Error(`unexpected ${path}`);
  };

  // Pin Date.now for exact deterministic comparison
  const FixedDate = class extends Date {
    constructor(...args) { super(...(args.length ? args : [now])); }
    static now() { return now; }
  };

  const { p: nextP } = makeHarness({ extra: { Date: FixedDate } });
  nextP.get = mockGet;
  const nextRes = await nextP.forYou(lib, ["tt404"]);

  const syncedStorage = new Map();
  const syncedP = runWithApiKeys(pluginSrc.slice(a, b) + "\nveraSearch", {
    URL, Date: FixedDate, Math, JSON, Promise, Number, Set, Map, Array, Object, String, RegExp, Symbol, AbortSignal, setTimeout, clearTimeout,
    settings: { tmdbKey: "tmdb-key", veraOpenRouterKey: "", watchStats: false },
    localStorage: { getItem: (k) => (syncedStorage.has(k) ? syncedStorage.get(k) : null), setItem: (k, v) => syncedStorage.set(k, String(v)) },
    store: { get: (k, d) => d, set() {} },
    viewers: { current: () => ({ id: "a", stremioId: "p1" }), key: (k) => `a:${k}` },
  });
  syncedP.get = mockGet;
  const syncedRes = await syncedP.forYou(lib, ["tt404"]);

  assert.equal(nextRes.name, EXPECTED_V3.name);
  assert.deepEqual(Array.from(nextRes.list, (x) => x._id), EXPECTED_V3.ids, "RecSys v3 ranks on-taste Animation gem above Off taste");
  assert.ok(nextRes.list.every((x) => typeof x.reason === "string" && x.reason.length > 0), "every pick carries a compact provenance reason");
  assert.equal(syncedRes.name, EXPECTED_V3.name);
  assert.equal(JSON.stringify(syncedRes.list), JSON.stringify(nextRes.list), "synced dxbi.plugin.js AI-off forYou().list matches modular source byte-for-byte");
});

test("Fresh vote prior (25 TV / 50 movie) + topNonEnShare boost lets new seasonal anime outrank higher-vote English genre filler", async () => {
  const { p, reco } = makeHarness();
  const now = Date.now();
  const ago = (d) => new Date(now - d * DAY).toISOString();
  const recentDate = new Date(now - 12 * DAY).toISOString().slice(0, 10);
  const oldDate = new Date(now - 400 * DAY).toISOString().slice(0, 10);

  p.get = async (path, params = {}) => {
    if (path === "find/tt1") return { tv_results: [{ id: 1, genre_ids: [16, 10765], original_language: "ja" }] };
    if (path === "tv/1/recommendations") {
      return { results: [{ id: 101, name: "Older Anime", genre_ids: [16, 10765], original_language: "ja", first_air_date: oldDate, vote_average: 8.5, vote_count: 500, popularity: 50 }] };
    }
    if (path === "discover/tv" && params.with_original_language === "ja") {
      return { results: [{ id: 202, name: "New Seasonal Anime", genre_ids: [16, 10765], original_language: "ja", first_air_date: recentDate, vote_average: 8.3, vote_count: 20, popularity: 45 }] };
    }
    if (path === "discover/tv") {
      return { results: [{ id: 201, name: "Big English Cartoon", genre_ids: [16, 10765], original_language: "en", first_air_date: recentDate, vote_average: 7.4, vote_count: 600, popularity: 160 }] };
    }
    const m = path.match(/^tv\/(\d+)\/external_ids$/);
    if (m) return { imdb_id: `tt${m[1]}` };
    throw new Error(`unexpected ${path}`);
  };

  const lib = [
    { _id: "tt1", type: "series", name: "Favorite Anime", state: { lastWatched: ago(2), timesWatched: 12, duration: 1500, overallTimeWatched: 18000 } },
  ];
  const res = await reco.recs.forYou(lib, [], 10, 10);
  assert.equal(res.fresh[0]._id, "tt202", "well-rated recent seasonal anime ranks ahead of higher-vote English genre filler in Fresh");
  assert.equal(reco.recs.forYouQuality([1, "", "", [], "", 0, 8.0, 300, 10]).toFixed(6), reco.recs.forYouQuality([1, "", "", [], "", 0, 8.0, 300, 10], 300).toFixed(6), "default prior stays 300 for main For you");
});

test("REV 135: dismiss signal lifecycle, 8th tuple share/merge, prefix isolation, and tasteIsDismissed guards", async () => {
  const storeData = {};
  const { p, reco } = makeHarness({
    extra: {
      stats: { device: () => "dev0000001" },
      store: {
        data: storeData,
        get: (k, d) => (k in storeData ? storeData[k].v : d),
        set: (k, v) => { storeData[k] = { t: Date.now(), v }; },
      },
    },
  });
  const now = Date.now();
  const ago = (d) => new Date(now - d * DAY).toISOString();

  // Optional type + non-tt ignored
  assert.equal(reco.signals.noteForYouSignal("a", { kind: "dismiss", id: "tmdb:99" }).ok, true);
  assert.equal(reco.signals.noteForYouSignal("a", { kind: "dismiss", id: "tmdb:99" }).changed, false);
  const r1 = reco.signals.noteForYouSignal("a", { kind: "dismiss", id: "tt701", type: "", name: "Early Exit" });
  assert.equal(r1.ok, true);
  assert.equal(r1.changed, true);

  // Share encodes 8th tuple element only when dismissedAt > 0, and a qualifying visit's time 9th (after a 0 for none)
  reco.signals.noteForYouSignal("a", { kind: "dwell", id: "tt702", type: "movie", name: "Liked", ms: 8000 });
  reco.signals.noteForYouSignal("a", { kind: "dwell", id: "tt706", type: "movie", name: "Glanced", ms: 900 });
  reco.signals.shareForYouSignals("a", "a:p1");
  const shared = storeData["forYouSignals:a_dev0000001"].v;
  assert.equal(shared.items.tt701.length, 8, "dismissed item carries 8th tuple element");
  assert.ok(shared.items.tt701[7] > 0);
  assert.equal(shared.items.tt702.length, 9, "a qualifying (>= 5 s) visit carries its time 9th");
  assert.equal(shared.items.tt702[7], 0, "with 0 for no dismissal, which older apps read as none");
  assert.ok(shared.items.tt702[8] > 0);
  assert.equal(shared.items.tt706.length, 7, "a short visit, never dismissed, stays 7 elements");

  // Other device copy merges 8th element, 7-element legacy compat holds, and prefix-collision viewer a_2 is ignored
  storeData["forYouSignals:a_dev0000002"] = { t: now, v: { sid: "p1", items: { tt703: ["m", 0, 0, 0, 0, 0, "Remote Dismiss", now - 5000], tt704: ["m", 4, now - 5000, 0, 0, 0, "Legacy Seven"] } } };
  storeData["forYouSignals:a_2_dev0000003"] = { t: now, v: { sid: "p1", items: { tt705: ["m", 0, 0, 0, 0, 0, "Other Viewer", now - 1000] } } };
  const merged = reco.signals.forYouSignalsFor("a", "p1");
  assert.ok(merged.tt703 && merged.tt703.dismissedAt > 0, "merges remote 8th tuple element");
  assert.equal(merged.tt704.seen, 4, "reads 7-element legacy tuple");
  assert.equal(merged.tt705, undefined, "viewer prefix a_2_dev does not leak into viewer a");

  // tasteIsDismissed guards
  const earlyFilm = { _id: "tt701", type: "movie", name: "Early Exit", state: { lastWatched: ago(4), duration: 7200, overallTimeWatched: 2000, timesWatched: 0 } };
  const resumedFilm = { ...earlyFilm, state: { ...earlyFilm.state, lastWatched: new Date(now + 120e3).toISOString() } };
  const halfWatchedFilm = { ...earlyFilm, state: { ...earlyFilm.state, overallTimeWatched: 4000 } };
  const finishedFilm = { ...earlyFilm, state: { ...earlyFilm.state, timesWatched: 1, overallTimeWatched: 7200 } };
  const earlySeries = { _id: "tt703", type: "series", name: "Early Show", state: { lastWatched: ago(3), duration: 3000000, overallTimeWatched: 3000000, timesWatched: 1, video_id: "tt703:1:1" } };
  const deepSeries = { _id: "tt703", type: "series", name: "Deep Show", state: { lastWatched: ago(3), duration: 3000000, overallTimeWatched: 12000000, timesWatched: 4, video_id: "tt703:1:4" } };

  assert.equal(reco.taste.tasteIsDismissed(earlyFilm, { dismissedAt: now }, now), true, "28% dismissed film counts as dismissed");
  assert.equal(reco.taste.tasteIsDismissed(resumedFilm, { dismissedAt: now }, now), false, "resumed >60s after dismissal clears dismissal");
  assert.equal(reco.taste.tasteIsDismissed(halfWatchedFilm, { dismissedAt: now }, now), false, ">=50% film is protected");
  assert.equal(reco.taste.tasteIsDismissed(finishedFilm, { dismissedAt: now }, now), false, "finished film is protected");
  assert.equal(reco.taste.tasteIsDismissed(earlySeries, { dismissedAt: now }, now), true, "1-ep dismissed series counts as dismissed");
  // REV 139: dismissal-only share includes _t keepalive so pre-REV 135 clients don't prune it, while addSharedForYouSignals ignores _t
  const soloStore = {};
  const solo = makeHarness({
    extra: {
      viewers: { current: () => ({ id: "a", stremioId: "p1" }), key: (k) => `a:${k}` },
      stats: { device: () => "dev0000009" },
      store: {
        data: soloStore,
        get: (k, d) => (k in soloStore ? soloStore[k].v : d),
        set: (k, v) => { soloStore[k] = { t: Date.now(), v }; },
      },
    },
  });
  solo.reco.signals.noteForYouSignal("a", { kind: "dismiss", id: "tt888", type: "movie", name: "Only Dismiss" });
  solo.reco.signals.shareForYouSignals("a", "a:p1");
  const soloShared = soloStore["forYouSignals:a_dev0000009"].v;
  assert.ok(Array.isArray(soloShared.items._t) && soloShared.items._t[2] > 0, "dismissal-only share writes _t keepalive in a[2] for pre-REV 135 clients");
  const oldClientNewest = Object.values(soloShared.items).reduce((m, a) => Math.max(m, Array.isArray(a) ? Math.max(Number(a[2]) || 0, Number(a[5]) || 0) : 0), 0);
  assert.ok(Date.now() - oldClientNewest < 60000, "pre-REV 135 prune sees dismissal-only share as fresh");
  storeData["forYouSignals:a_dev0000009"] = soloStore["forYouSignals:a_dev0000009"];
  const fromOther = {};
  reco.signals.addSharedForYouSignals(fromOther, "a", "p1");
  assert.equal(fromOther._t, undefined, "addSharedForYouSignals ignores _t keepalive");
  assert.ok(fromOther.tt888 && fromOther.tt888.dismissedAt > 0, "addSharedForYouSignals still merges tt888 dismissal");

  // REV 139: a dismissed title never falls back to e: 0.1 seed weight when no active watches exist for its type,
  // and a dismissed rewound title (cleared lastWatched) never enters savedType or tasteSnapshot positive taste
  const dismissedOnly = makeHarness({
    extra: { viewers: { current: () => ({ id: "a", stremioId: "p1" }), key: (k) => `a:${k}` } },
  });
  dismissedOnly.p.get = async (path) => {
    if (path === "find/tt910") return { movie_results: [{ id: 910, genre_ids: [28], original_language: "en" }], tv_results: [] };
    if (path === "find/tt912") return { movie_results: [{ id: 912, genre_ids: [878], original_language: "en" }], tv_results: [] };
    if (path === "movie/910/recommendations") return { results: [{ id: 911, title: "Should Not Seed", genre_ids: [28], original_language: "en", release_date: "2020-01-01", poster_path: "/p.jpg", vote_average: 8, vote_count: 500, popularity: 30 }] };
    if (path === "movie/912/recommendations") return { results: [{ id: 913, title: "Eligible Rec", genre_ids: [878], original_language: "en", release_date: "2020-01-01", poster_path: "/p2.jpg", vote_average: 8, vote_count: 500, popularity: 30 }] };
    const m = path.match(/^movie\/(\d+)\/external_ids$/);
    if (m) return { imdb_id: `tt${m[1]}` };
    if (path.startsWith("discover/")) return { results: [] };
    throw new Error("unexpected " + path);
  };
  dismissedOnly.reco.signals.noteForYouSignal("a", { kind: "dismiss", id: "tt910", type: "movie", name: "Dismissed Sole Film" });
  const onlyDismissedRes = await dismissedOnly.reco.recs.forYou([
    { _id: "tt910", type: "movie", name: "Dismissed Sole Film", state: { lastWatched: ago(2), duration: 7200, overallTimeWatched: 2160, timesWatched: 0 } },
  ], [], 10, 0);
  assert.equal(onlyDismissedRes, null, "sole 30%-watched dismissed movie does not fall back to seeding For you");

  // Verify cold-cache dismissed rewound film is resolved into `have` BEFORE AI candidate lists AND into tasteSnapshot.excludeTmdbKeys
  let aiSeenCandidates = null;
  const coldDismiss = makeHarness({
    extra: {
      viewers: { current: () => ({ id: "a", stremioId: "p1" }), key: (k) => `a:${k}` },
      forYou: {
        history: () => [
          { _id: "tt912", type: "movie", name: "Eligible Film", state: { lastWatched: ago(40), duration: 7200, overallTimeWatched: 7200, timesWatched: 1 } },
          { _id: "tt910", type: "movie", name: "Dismissed Sole Film", _mtime: ago(0), state: {} },
        ],
      },
    },
  });
  coldDismiss.p.get = async (path) => {
    if (path === "find/tt910") return { movie_results: [{ id: 910, genre_ids: [28], original_language: "en" }], tv_results: [] };
    if (path === "find/tt912") return { movie_results: [{ id: 912, genre_ids: [878], original_language: "en" }], tv_results: [] };
    if (path === "movie/912/recommendations") return { results: [
      { id: 910, title: "Dismissed Sole Film", genre_ids: [28], original_language: "en", release_date: "2020-01-01", poster_path: "/p.jpg", vote_average: 8, vote_count: 500, popularity: 30 },
      { id: 913, title: "Eligible Rec", genre_ids: [878], original_language: "en", release_date: "2020-01-01", poster_path: "/p2.jpg", vote_average: 8, vote_count: 500, popularity: 30 },
    ] };
    const m = path.match(/^movie\/(\d+)\/external_ids$/);
    if (m) return { imdb_id: `tt${m[1]}` };
    if (path.startsWith("discover/")) return { results: [] };
    throw new Error("unexpected " + path);
  };
  coldDismiss.reco.recs.forYouRerank = async (byType) => { aiSeenCandidates = (byType.movie?.list || []).map((x) => x[0]); return true; };
  coldDismiss.reco.signals.noteForYouSignal("a", { kind: "dismiss", id: "tt910", type: "movie", name: "Dismissed Sole Film" });
  const coldRes = await coldDismiss.reco.recs.forYou([
    { _id: "tt912", type: "movie", name: "Eligible Film", state: { lastWatched: ago(40), duration: 7200, overallTimeWatched: 7200, timesWatched: 1 } },
    { _id: "tt910", type: "movie", name: "Dismissed Sole Film", _mtime: ago(0), temp: true, state: {} },
  ], [], 10, 0);
  assert.ok(coldRes && coldRes.list.some((x) => x._id === "tt913"));
  assert.equal(coldRes.name.includes("Dismissed Sole Film"), false, "dismissed rewound title never enters savedType or row name");
  assert.equal(aiSeenCandidates && aiSeenCandidates.includes(910), false, "cold-cache dismissed temp/rewound title excluded from have before AI reranking");
  const snap = coldDismiss.reco.recs.tasteSnapshot("a", now);
  assert.equal(snap.dismissedImdbIds.has("tt910"), true, "dismissed rewound title tracked in tasteSnapshot.dismissedImdbIds");
  assert.equal(snap.excludeTmdbKeys.has("movie/910"), true, "dismissed rewound title included in tasteSnapshot.excludeTmdbKeys");
  assert.equal(snap.hardExcludeTmdbKeys.has("movie/910"), true, "dismissed rewound title included in tasteSnapshot.hardExcludeTmdbKeys");
});

test("REV 135: searchImdb signal lookup, tmdb:<n> exclusion, rewatch 1.25x boost, dismiss zeroing without droppedItems, and stem spacing", async () => {
  const now = Date.now();
  const ago = (d) => new Date(now - d * DAY).toISOString();
  const oldDate = new Date(now - 300 * DAY).toISOString().slice(0, 10);
  const storeMap = { searchImdb: { "movie:201": "tt201", "movie:202": "tt202" } };
  const { p, reco } = makeHarness({
    extra: {
      store: { get: (k, d) => (k in storeMap ? storeMap[k] : d), set: (k, v) => { storeMap[k] = v; } },
    },
  });

  // Record signals: tt201 ignored 5x (-0.24), tt202 dwelt 10s (+0.08), tt3 dismissed at 30%
  reco.signals.noteForYouSignal("a", { kind: "dismiss", id: "tt3", type: "movie", name: "Dismissed 30%" });
  reco.signals.noteForYouSignal("a", { kind: "dwell", id: "tt202", type: "movie", name: "Explored Gem", ms: 10000 });
  const rawSig = JSON.parse(reco.signals.readForYouSignals ? JSON.stringify(reco.signals.readForYouSignals()) : "{}");
  rawSig.byViewer["a:p1"].tt201 = { type: "movie", name: "Ignored Pick", seen: 5, seenAt: now - 1000, opens: 0, dwellMs: 0, openAt: 0 };
  reco.signals.saveForYouSignals(rawSig);

  // Verify tasteApplySignalOrder moves #0 (-0.24) below #1 and lifts #1 (+0.08) above #0
  const ordered = reco.taste.tasteApplySignalOrder([[201, "A"], [202, "B"], [203, "C"]], new Map([[201, -0.24], [202, 0.08]]));
  assert.deepEqual(ordered.map((x) => x[0]), [202, 203, 201], "additive rank-shift moves #0 fatigued down and #1 explored up");

  // Verify tasteSpaceStems spaces identical stems without dropping anything
  const spaced = reco.taste.tasteSpaceStems([[1, "Iron Bastion"], [2, "Iron Bastion: Reckoning"], [3, "Iron Bastion 3"], [4, "Velvet Orbit"], [5, "Up"], [6, "Cinder Harbor"]], 3);
  assert.equal(spaced.length, 6, "never drops items");
  assert.equal(spaced[0][0], 1);
  assert.notEqual(spaced[1][0], 2, "second franchise entry deferred");
  assert.notEqual(spaced[2][0], 2, "kept apart across gap=3");

  // Verify rewatch boost on film without changing veraWatch.engaged() <= 1
  const rewatchedFilm = { _id: "tt2", type: "movie", name: "Loved Twice", state: { lastWatched: ago(20), timesWatched: 3, duration: 6000, overallTimeWatched: 18000 } };
  const singleFilm = { _id: "tt1", type: "movie", name: "Watched Once", state: { lastWatched: ago(20), timesWatched: 1, duration: 6000, overallTimeWatched: 6000 } };
  assert.equal(reco.taste.tasteRewatchBoost(rewatchedFilm, now), 1.25);
  assert.equal(reco.taste.tasteRewatchBoost(singleFilm, now), 1);

  // End-to-end forYou(): tt202 boosted over tt201 via searchImdb; tmdb:205 excluded via have; dismissed 30% tt3 excluded from seeds AND droppedItems
  let capturedDropped = null;
  reco.recs.forYouRerank = async (byType, dropped) => { capturedDropped = dropped; return true; };
  p.get = async (path) => {
    if (path === "find/tt1") return { movie_results: [{ id: 1, genre_ids: [18], original_language: "en" }] };
    if (path === "find/tt2") return { movie_results: [{ id: 2, genre_ids: [878], original_language: "en" }] };
    if (path === "find/tt3") return { movie_results: [{ id: 3, genre_ids: [35], original_language: "en" }] };
    if (path === "movie/1/recommendations") {
      return {
        results: [
          { id: 205, title: "Already Watched Via TMDB", genre_ids: [18], original_language: "en", release_date: oldDate, vote_average: 9.0, vote_count: 5000, popularity: 200 },
          { id: 201, title: "Ignored Pick", genre_ids: [18], original_language: "en", release_date: oldDate, vote_average: 8.0, vote_count: 500, popularity: 50 },
          { id: 202, title: "Explored Gem", genre_ids: [18], original_language: "en", release_date: oldDate, vote_average: 8.0, vote_count: 500, popularity: 50 },
        ],
      };
    }
    if (path === "movie/2/recommendations") {
      return { results: [{ id: 210, title: "Rewatch Seed Rec", genre_ids: [878], original_language: "en", release_date: oldDate, vote_average: 8.0, vote_count: 500, popularity: 50 }] };
    }
    if (path === "movie/3/recommendations") throw new Error("dismissed 30% title should never be queried as a seed");
    if (path === "discover/movie") return { results: [] };
    const m = path.match(/^movie\/(\d+)\/external_ids$/);
    if (m) return { imdb_id: `tt${m[1]}` };
    throw new Error(`unexpected ${path}`);
  };

  const lib = [
    singleFilm,
    rewatchedFilm,
    { _id: "tt3", type: "movie", name: "Dismissed 30%", state: { lastWatched: ago(4), timesWatched: 0, duration: 7200, overallTimeWatched: 2200 } },
    { _id: "tmdb:205", type: "movie", name: "Already Watched Via TMDB", state: { lastWatched: ago(10), timesWatched: 1, duration: 6000, overallTimeWatched: 6000 } },
  ];

  const res = await reco.recs.forYou(lib, [], 10, 0);
  const ids = res.list.map((x) => x._id);
  assert.equal(ids.includes("tt205"), false, "tmdb:205 library entry excluded via have");
  assert.ok(ids.indexOf("tt202") < ids.indexOf("tt201"), "searchImdb-mapped dwell (+0.08) outranks ignored (-0.24)");
  assert.equal(ids[0], "tt210", "rewatched film (1.25x) leads single-watch seed at equal recency");
  assert.equal(capturedDropped.includes("Dismissed 30%"), false, "30%-watched dismissed title does NOT enter droppedItems");
});

test("REV 135: hasAiKey applies signalAdj exactly once when AI fails or skips a list, and never double-applies when Decisions applied it", async () => {
  const now = Date.now();
  const ago = (d) => new Date(now - d * DAY).toISOString();
  const oldDate = new Date(now - 300 * DAY).toISOString().slice(0, 10);
  const storeMap = { searchImdb: { "movie:201": "tt201", "movie:202": "tt202" } };
  const { p, reco } = makeHarness({
    key: "tmdb-key",
    aiKey: "sk-or-test",
    extra: {
      store: { get: (k, d) => (k in storeMap ? storeMap[k] : d), set: (k, v) => { storeMap[k] = v; } },
    },
  });

  // tt201 ignored 5x (-0.24), tt202 dwelt 10s (+0.08)
  reco.signals.noteForYouSignal("a", { kind: "dwell", id: "tt202", type: "movie", name: "Explored", ms: 10000 });
  const rawSig = reco.signals.readForYouSignals();
  rawSig.byViewer["a:p1"].tt201 = { type: "movie", name: "Ignored", seen: 5, seenAt: now - 1000, opens: 0, dwellMs: 0, openAt: 0 };
  reco.signals.saveForYouSignals(rawSig);

  p.get = async (path) => {
    if (path === "find/tt1") return { movie_results: [{ id: 1, genre_ids: [18], original_language: "en" }] };
    if (path === "movie/1/recommendations") {
      return {
        results: [
          { id: 201, title: "Ignored", genre_ids: [18], original_language: "en", release_date: oldDate, vote_average: 8.5, vote_count: 1000, popularity: 100 },
          { id: 202, title: "Explored", genre_ids: [18], original_language: "en", release_date: oldDate, vote_average: 8.0, vote_count: 500, popularity: 50 },
        ],
      };
    }
    if (path === "discover/movie") return { results: [] };
    const m = path.match(/^movie\/(\d+)\/external_ids$/);
    if (m) return { imdb_id: `tt${m[1]}` };
    throw new Error(`unexpected ${path}`);
  };

  const lib = [{ _id: "tt1", type: "movie", name: "Seed", state: { lastWatched: ago(2), timesWatched: 1, duration: 6000, overallTimeWatched: 6000 } }];

  // Case 1: Chat / failed Decisions (sigApplied.list stays false) -> fallback applies signalAdj once!
  reco.recs.forYouRerank = async () => false;
  const rChat = await reco.recs.forYou(lib, [], 10, 0);
  assert.deepEqual(Array.from(rChat.list, (x) => x._id), ["tt202", "tt201"], "unapplied AI fallback still applies signalAdj");

  // Case 2: Partial Decisions already applied sigApplied.list = true -> fallback must NOT re-reorder!
  reco.recs.forYouRerank = async (byType) => {
    byType.movie.sigApplied.list = true;
    return false;
  };
  const rApplied = await reco.recs.forYou(lib, [], 10, 0);
  assert.deepEqual(Array.from(rApplied.list, (x) => x._id), ["tt201", "tt202"], "list marked sigApplied=true is never double-reordered");
});

test("REV 136: tasteGenreIdf, tasteGenreScores, and IDF-weighted topGenres", async () => {
  const { p, reco } = makeHarness();
  const dramaMovie = reco.taste.tasteGenreIdf(18, "movie");
  const scifiMovie = reco.taste.tasteGenreIdf(878, "movie");
  const mysteryMovie = reco.taste.tasteGenreIdf(9648, "movie");
  const dramaTv = reco.taste.tasteGenreIdf(18, "series");
  const animTv = reco.taste.tasteGenreIdf(16, "series");
  const animMovie = reco.taste.tasteGenreIdf(16, "movie");

  assert.ok(dramaMovie < 1 && dramaMovie >= 0.85, "Movie Drama penalized gently within [0.85, 1)");
  assert.ok(scifiMovie > 1 && mysteryMovie > scifiMovie && mysteryMovie <= 1.18, "Distinctive genres lifted within (1, 1.18]");
  assert.ok(dramaTv < 1 && animMovie > animTv, "Separate movie/TV base tables lift movie Animation more than TV Animation");
  for (const capId of [10770, 10766, 10767, 10763, 10764, 10762]) {
    assert.ok(reco.taste.tasteGenreIdf(capId, "series") <= 1, `Cap-one genre ${capId} never exceeds 1`);
    assert.ok(reco.taste.tasteGenreIdf(capId, "movie") <= 1, `Cap-one movie genre ${capId} never exceeds 1`);
  }

  // Per-profile normalization preserves weighted-average scale
  const genres = new Map([[18, 10], [878, 8]]);
  const scores = reco.taste.tasteGenreScores(genres, 18, "movie");
  const rawSum = (10 / 18) * 10 + (8 / 18) * 8;
  const idfSum = scores.get(18) * 10 + scores.get(878) * 8;
  assert.ok(Math.abs(scores.get(18) * 10 / 18 + scores.get(878) * 8 / 18 - (10 * 10 + 8 * 8) / (18 * 18)) < 0.05);
  assert.ok(scores.get(878) / (8 / 18) > 1 && scores.get(18) / (10 / 18) < 1, "Sci-Fi lifted relative to Drama");
  assert.ok(Math.abs((scores.get(18) + scores.get(878)) - 1) < 0.05, "sum of normalized shares stays near 1");
  assert.ok(idfSum > 0 && rawSum > 0);
});

test("REV 136: tasteBulkImportIndices and tasteTwoTimescaleWeights", () => {
  const { p, reco } = makeHarness();
  const t0 = Date.UTC(2026, 11, 1, 12, 0, 0);

  // 6 watches within 10 min is NOT a bulk import; 7 IS
  const six = Array.from({ length: 6 }, (_, i) => ({ ts: t0 + i * 60e3, saved: false }));
  assert.equal(reco.taste.tasteBulkImportIndices(six).size, 0, "6 watches in 10 min not flagged as bulk");
  const seven = Array.from({ length: 7 }, (_, i) => ({ ts: t0 + i * 60e3, saved: false }));
  assert.equal(reco.taste.tasteBulkImportIndices(seven).size, 7, "7 watches in 10 min flagged as bulk");

  // Single recent watch or single recent rewatch with older history (S <= 1.25) -> exact long-term weights unchanged
  const oneOff = [
    { e: 1, d: 1, ts: t0, saved: false, marked: false, boost: 1.25 },
    { e: 1, d: 150, ts: t0 - 150 * DAY, saved: false, marked: false, boost: 1 },
    { e: 1, d: 180, ts: t0 - 180 * DAY, saved: false, marked: false, boost: 1 },
  ];
  const oneOffLong = oneOff.map((x) => reco.taste.tasteWeight(x.e, x.d, 180) * x.boost);
  const oneOffTw = Array.from(reco.taste.tasteTwoTimescaleWeights(oneOff, { longHalfLife: 180, shortHalfLife: 21 }));
  assert.deepEqual(oneOffTw, oneOffLong, "single recent rewatch stays strictly on long-term weights (gamma = 0)");

  // Saved items and whole-series marks never trigger short-term momentum
  const savedOnly = [
    { e: 0.45, d: 1, ts: t0, saved: true, marked: false, boost: 1 },
    { e: 0.45, d: 1, ts: t0, saved: true, marked: false, boost: 1 },
    { e: 0.45, d: 1, ts: t0, saved: true, marked: false, boost: 1 },
    { e: 0.45, d: 1, ts: t0, saved: true, marked: false, boost: 1 },
    { e: 1, d: 1, ts: t0, saved: false, marked: true, boost: 1 },
    { e: 1, d: 1, ts: t0, saved: false, marked: true, boost: 1 },
  ];
  assert.deepEqual(
    Array.from(reco.taste.tasteTwoTimescaleWeights(savedOnly, { longHalfLife: 180, shortHalfLife: 21 })),
    savedOnly.map((x) => reco.taste.tasteWeight(x.e, x.d, 180)),
    "saved and whole-series marked titles never contribute to short-term mass",
  );

  // 4 genuine recent watches shift weight toward recent items while preserving total mass L
  const shift = [
    ...Array.from({ length: 4 }, (_, i) => ({ e: 1, d: 1 + i, ts: t0 - (i + 1) * DAY, saved: false, marked: false, boost: 1 })),
    ...Array.from({ length: 8 }, (_, i) => ({ e: 1, d: 140 + i * 5, ts: t0 - (140 + i * 5) * DAY, saved: false, marked: false, boost: 1 })),
  ];
  const shiftLong = shift.map((x) => reco.taste.tasteWeight(x.e, x.d, 180));
  const shiftTw = Array.from(reco.taste.tasteTwoTimescaleWeights(shift, { longHalfLife: 180, shortHalfLife: 21 }));
  const sumLong = shiftLong.reduce((a, b) => a + b, 0);
  const sumTw = shiftTw.reduce((a, b) => a + b, 0);
  assert.ok(Math.abs(sumTw - sumLong) < 1e-9, "total mass L is preserved exactly");
  assert.ok(shiftTw[0] > shiftLong[0] && shiftTw[11] < shiftLong[11], "sustained recent binge lifts recent items over old ones");

  // 7-item bulk import today is excluded from short-term mass (gamma = 0)
  const bulk = [
    ...Array.from({ length: 7 }, (_, i) => ({ e: 1, d: 0.1, ts: t0 + i * 60e3, saved: false, marked: false, boost: 1 })),
    { e: 1, d: 120, ts: t0 - 120 * DAY, saved: false, marked: false, boost: 1 },
  ];
  assert.deepEqual(
    Array.from(reco.taste.tasteTwoTimescaleWeights(bulk, { longHalfLife: 180, shortHalfLife: 21 })),
    bulk.map((x) => reco.taste.tasteWeight(x.e, x.d, 180)),
    "7-item bulk import stays strictly on long-term weights",
  );
});

test("REV 136: demoteCrossRow, cachedForYouIds, and activeBillboardIds isolation", () => {
  const now = Date.now();
  let curViewer = { id: "a", stremioId: "p1", kids: false };
  const ls = new Map();
  let heroObj = {
    items: [{ id: "tt901" }, { id: "tt902" }],
    veraMeta: { owner: "a:p1:mixed" },
  };
  let aiBb = null;
  const settingsObj = { tmdbKey: "k", billboard: true, forYou: true };
  const { p, reco } = makeHarness({
    extra: {
      settings: settingsObj,
      viewers: { current: () => curViewer, key: (k) => `${curViewer.id}:${k}` },
      localStorage: {
        getItem: (k) => (ls.has(k) ? ls.get(k) : null),
        setItem: (k, v) => { ls.set(k, String(v)); },
        removeItem: (k) => { ls.delete(k); },
      },
      hero: heroObj,
      veraAi: { readBillboardCache: () => aiBb },
    },
  });

  // demoteCrossRow preserves relative order, never drops, returns same ref on no-op
  const items = [{ _id: "tt1" }, { _id: "tt2" }, { _id: "tt3" }, { _id: "tt4" }];
  assert.equal(reco.recs.demoteCrossRow(items, new Set(["tt999"])), items, "no-op returns same array reference");
  const moved = reco.recs.demoteCrossRow(items, new Set(["tt1", "tt3"]));
  assert.deepEqual(Array.from(moved, (x) => x._id), ["tt2", "tt4", "tt1", "tt3"], "claimed items move to tail in relative order");

  // cachedForYouIds enforces vera 8|9, 24h TTL, viewer sig, and stremioId match
  ls.set("dxbi.forYou", JSON.stringify({
    vera: 10, t: now - 1000, sig: "a|ttSeed", profile: "p1",
    list: [{ _id: "tt10", type: "movie" }, { _id: "tt20", type: "series" }],
    fresh: [{ _id: "tt30", type: "movie" }],
  }));
  const fyOk = reco.recs.cachedForYouIds("a", "p1", now);
  assert.deepEqual([...fyOk.all].sort(), ["tt10", "tt20", "tt30"]);
  assert.equal(reco.recs.cachedForYouIds("b", "p1", now).all.size, 0, "other viewer rejected");
  assert.equal(reco.recs.cachedForYouIds("a", "p2", now).all.size, 0, "other Stremio profile rejected");
  assert.equal(reco.recs.cachedForYouIds("a", "p1", now + 25 * 3600e3).all.size, 0, "stale >24h cache rejected");

  // activeBillboardIds reads hero.items when owner matches, prefers AI cache when present, empty on kids/mismatch
  assert.deepEqual([...p.activeBillboardIds()], ["tt901", "tt902"], "reads hero.items for matching viewer:stremioId:source");
  heroObj.veraMeta.owner = "other:p1:mixed";
  assert.equal(reco.recs.activeBillboardIds().size, 0, "rejects mismatched hero owner");
  aiBb = [{ id: "tt801" }, { id: "tt802" }];
  assert.deepEqual([...p.activeBillboardIds()], ["tt801", "tt802"], "prefers AI billboard cache");
  settingsObj.billboard = false;
  assert.equal(reco.recs.activeBillboardIds().size, 0, "disabled billboard setting returns empty Set");
  settingsObj.billboard = true;
  settingsObj.forYou = false;
  assert.equal(reco.recs.cachedForYouIds("a", "p1", now).all.size, 0, "disabled forYou setting returns empty Set");
  settingsObj.forYou = true;
  curViewer = { id: "a", stremioId: "p1", kids: true };
  assert.equal(reco.recs.activeBillboardIds().size, 0, "kids profile returns empty Set");
  assert.equal(reco.recs.cachedForYouIds("a", "p1", now).all.size, 0, "kids profile returns empty cachedForYouIds");
});
