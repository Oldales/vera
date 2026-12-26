import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { createOpenRouterClient } from "../../ai/openrouter.js";
import { createMoodAi } from "../../ai/moods.js";
import { veraAdultTitleMarked } from "../../core/adult-safety.js";
import { veraGenres } from "../../reco/genres.js";
import { VERIFIED_TMDB_KEYWORDS as KW } from "../../reco/tmdb-keywords.js";
import { createTaste } from "../../reco/taste.js";
import { moduleScript } from "../../module-script.mjs";
import { VERA_FILTERED_DX_METHODS } from "../../bridge/contract.js";
import { VERA_LISTS } from "../../bridge/engine-rpc.js";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const read = (rel) => readFileSync(join(root, rel), "utf8");

function makeHarness({ kids = 0, tmdbKey = "tmdb-key", aiKey = "", tvdbKey = "", tmdbHandler = null, fetchHandler = null, keepFn = null } = {}) {
  const storage = new Map();
  const storeData = new Map();
  let curViewer = { id: "v1", stremioId: "s1", kids };
  const settings = { tmdbKey, veraOpenRouterKey: aiKey, veraAiModel: "typesafe/jev-1.14", tvdbKey };
  const localStorage = {
    getItem: (k) => (storage.has(k) ? storage.get(k) : null),
    setItem: (k, v) => storage.set(k, String(v)),
    removeItem: (k) => storage.delete(k),
  };
  const store = {
    get: (k, d = null) => (storeData.has(k) ? storeData.get(k) : d),
    set: (k, v) => storeData.set(k, v),
  };
  const viewers = {
    key: (k) => `${curViewer.id}:${k}`,
    current: () => curViewer,
  };
  const restrict = { kidsAge: () => curViewer.kids || 0 };
  const apiKey = (k) => String(settings[k] || "").trim();

  const tmdbCalls = [];
  const defaultTmdb = async (path, params = {}) => {
    tmdbCalls.push({ path, params: { ...params } });
    if (tmdbHandler) {
      const r = await tmdbHandler(path, params);
      if (r !== undefined) return r;
    }
    if (/^genre\/(movie|tv)\/list$/.test(path)) {
      return { genres: [{ id: 16, name: "Animation" }, { id: 18, name: "Drama" }, { id: 27, name: "Horror" }, { id: 35, name: "Comedy" }, { id: 878, name: "Science Fiction" }, { id: 9648, name: "Mystery" }, { id: 10751, name: "Family" }, { id: 10765, name: "Sci-Fi & Fantasy" }] };
    }
    if (/^(movie|tv)\/\d+\/external_ids$/.test(path)) {
      const id = path.split("/")[1];
      return { imdb_id: `tt${String(id).padStart(7, "0")}` };
    }
    if (path === "discover/movie" || path === "discover/tv") {
      const media = path === "discover/movie" ? "movie" : "tv";
      const pg = Number(params.page) || 1;
      const baseId = (media === "movie" ? 1000 : 5000) + pg * 100;
      return {
        page: pg,
        total_pages: 5,
        total_results: 100,
        results: Array.from({ length: 20 }, (_, i) => ({
          id: baseId + i,
          title: media === "movie" ? `Film ${baseId + i}` : undefined,
          name: media === "tv" ? `Series ${baseId + i}` : undefined,
          poster_path: `/p${baseId + i}.jpg`,
          genre_ids: media === "movie" ? [35, 10751] : [35, 10751],
          release_date: media === "movie" ? "2024-05-01" : undefined,
          first_air_date: media === "tv" ? "2024-05-01" : undefined,
          original_language: "en",
          vote_average: 7.4 + (i % 5) * 0.2,
          vote_count: 500 + i * 20,
          popularity: 100 - i,
        })),
      };
    }
    return { results: [] };
  };

  const ctx = vm.createContext({
    veraAdultTitleMarked,
    URL, Date, Math, JSON, Promise, Number, Set, Map, Array, Object, String, RegExp, Error, AbortSignal, setTimeout, clearTimeout,
    console,
    localStorage,
    store,
    viewers,
    restrict,
    settings,
    apiKey,
    log() {},
    fetch: fetchHandler || (async () => ({ ok: false, status: 404, json: async () => null })),
    core: () => ({ getState: async () => ({ profile: { addons: [] } }) }),
    api: { phone: { veraKeep: keepFn || (async (list) => list) } },
    viewerLibrary: { on: () => false, _rawRead: () => new Map(), mine: () => true },
    veraWatch: { episodic: () => false, shared: () => false, marks: () => ({}), settle: () => ({}), fill: async () => {} },
    forYou: { history: () => [] },
    homeLayout: { save: (d) => store.set(`homeLayout:${curViewer.id}`, d) },
  });

  // Load veraSearch inside VM so global store/viewers/restrict/apiKey work identically to plugin
  const searchSrc = read("vera/search/index.js");
  vm.runInContext(`${searchSrc}\n;globalThis.veraSearch = veraSearch;`, ctx);
  ctx.veraSearch.get = defaultTmdb;

  const client = createOpenRouterClient({
    settings,
    storage: localStorage,
    fetch: fetchHandler || (async () => ({ ok: false, status: 404, json: async () => null })),
    refreshSettings() {},
  });
  const moodAi = createMoodAi({ client, genres: veraGenres });
  const veraAi = Object.assign(Object.create(client), moodAi);

  const taste = createTaste({ watch: ctx.veraWatch });
  ctx.veraGenres = veraGenres;
  ctx.veraTaste = taste;
  ctx.veraAi = veraAi;
  vm.runInContext(`${moduleScript(["vera/reco/tmdb-keywords.js", "vera/reco/tags.js", "vera/reco/mood-sources.js", "vera/reco/moods.js"])}
globalThis.veraTags = createTags({ search: veraSearch, watch: veraWatch, genres: veraGenres });
globalThis.veraRecs = {
  tasteSnapshot: () => ({ topGenreIds: [878, 9648], clusters: [], multiLangs: [], watched: [], excludeTmdbKeys: new Set(), dismissedImdbIds: new Set() }),
  viewerTaste: () => ({ genreNames: veraGenres.TMDB_GENRE_NAMES, tagFor: (t, id) => veraTags.tagFor(t, id), formatTagHint: (e) => veraTags.formatTagHint(e) }),
  activeBillboardIds: () => [],
  cachedForYouIds: () => null,
  demoteCrossRow: (items) => items,
};
globalThis.veraMoodSources = createMoodSources({ search: veraSearch, tags: veraTags, genres: veraGenres });
globalThis.veraMood = createMoods({ search: veraSearch, recs: veraRecs, tags: veraTags, ai: veraAi, genres: veraGenres, taste: veraTaste, sources: veraMoodSources });`, ctx);
  const tags = ctx.veraTags;
  const sources = ctx.veraMoodSources;

  return {
    ctx,
    search: ctx.veraSearch,
    moods: ctx.veraMood,
    sources,
    ai: veraAi,
    tags,
    tmdbCalls,
    storage,
    storeData,
    setViewer: (v) => { curViewer = v; },
  };
}

test("Mood v2 Built-ins: all 12 adult moods support Series, Scary & Date night keepKeywords on TV, Together uses 2 clean lenses", async () => {
  const h = makeHarness({
    tmdbHandler: async (path, params) => {
      if (path === "discover/tv" && params.with_keywords) {
        // Simulate < 15 keyword hits on Scary TV to verify keepKeywords does NOT fall back to keywords: []
        return {
          page: 1, total_pages: 1, total_results: 5,
          results: Array.from({ length: 5 }, (_, i) => ({
            id: 7000 + i, name: `Haunted Show ${i}`, poster_path: `/h${i}.jpg`,
            genre_ids: [10765, 9648], first_air_date: "2023-10-01", original_language: "en", vote_average: 7.8, vote_count: 400, popularity: 80 - i,
          })),
        };
      }
      return undefined;
    },
  });

  const adultBuiltins = h.moods.BUILTIN_MOODS.filter((m) => !m.kidsOnly);
  assert.equal(adultBuiltins.length, 12, "12 adult built-in moods");
  for (const m of adultBuiltins) {
    assert.equal(h.moods.moodSupportsSeries(m, false), true, `built-in ${m.id} supports Series`);
  }

  // Scary Series keeps keywords even when < 15 results return (never falls back to generic TV!)
  const scary = h.moods.moodById("scary", undefined, false);
  const scaryFilter = h.moods.moodToFilter(scary, "series", "popular", false, false);
  h.tmdbCalls.length = 0;
  const scaryRes = await h.search.browse({ ...scaryFilter, ...scaryFilter.base }, 1);
  assert.equal(scaryRes.items.length, 5);
  const tvCalls = h.tmdbCalls.filter((c) => c.path === "discover/tv");
  assert.ok(tvCalls.length >= 1 && tvCalls.every((c) => !!c.params.with_keywords), "Scary TV never drops with_keywords");

  // Together (kids-only) builds 2 clean AND lenses (10751,12 and 10751,16) — never drops anyGenres behind genres!
  const together = h.moods.moodById("together", undefined, true);
  assert.ok(together);
  const tgLenses = h.sources.moodToLenses(together, { type: "movie" }, true);
  assert.equal(tgLenses.length, 2, "Together uses 2 explicit film lenses");
  assert.deepEqual(Object.keys(tgLenses[0].genres).filter((k) => tgLenses[0].genres[k] === 1).sort(), ["10751", "12"]);
  assert.deepEqual(Object.keys(tgLenses[1].genres).filter((k) => tgLenses[1].genres[k] === 1).sort(), ["10751", "16"]);
});

test("Mood v2 Kids Safety & Fail-Closed Gates: without_genres film+TV, updateCustomMood never downgrades, phone.veraMoodSeeds filtered, cached moodRows re-runs veraKeep", async () => {
  // 1. Bridge contract gates phone.veraMoodSeeds through veraKeep
  assert.ok(VERA_FILTERED_DX_METHODS.includes("phone.veraMoodSeeds"), "contract lists phone.veraMoodSeeds");
  assert.equal(typeof VERA_LISTS["phone.veraMoodSeeds"], "function", "engine-rpc filters phone.veraMoodSeeds");

  // 2. Kids params() ALWAYS emits without_genres for film (27,53,80,10752,10749) AND TV (10768,80)
  const hKids = makeHarness({ kids: 1 });
  const filmP = hKids.search.params({ ...hKids.search.defaults(), type: "movie" }, 1);
  const tvP = hKids.search.params({ ...hKids.search.defaults(), type: "series" }, 1);
  for (const g of ["27", "53", "80", "10752", "10749"]) {
    assert.ok(filmP.without_genres.split(",").includes(g), `kids movie params excludes ${g}`);
  }
  for (const g of ["10768", "80"]) {
    assert.ok(tvP.without_genres.split(",").includes(g), `kids TV params excludes ${g}`);
  }

  // 3. Kids normalizeCustomMood strips adult genres/TV genres/subgenres/AniList/seeds and keeps non-empty v1 anyGenres
  const norm = hKids.ai.normalizeCustomMood({
    anyGenres: [27, 53],
    tvGenres: [10768, 80],
    subgenres: ["noir", "cozy"],
    anilist: { genres: ["Horror", "Ecchi", "Slice of Life"], tags: ["Gore", "Iyashikei"] },
    seeds: [{ id: 1, media: "movie", title: "Adult Film", genreIds: [27] }, { id: 2, media: "movie", title: "Safe Film", genreIds: [16, 10751] }],
  }, "spooky cozy", { kids: true });
  assert.equal(norm.kidsSafe, true);
  assert.ok(norm.anyGenres.length > 0 && !norm.anyGenres.includes(27) && !norm.anyGenres.includes(53), "v1 fallback non-empty & safe");
  assert.ok(!norm.tvGenres || (!norm.tvGenres.includes(10768) && !norm.tvGenres.includes(80)), "TV banned stripped");
  assert.deepEqual(norm.subgenres, ["cozy"]);
  assert.deepEqual(norm.anilist.genres, ["Slice of Life"]);
  assert.deepEqual(norm.anilist.tags, ["Iyashikei"]);
  assert.equal(norm.seeds.length, 1);
  assert.equal(norm.seeds[0].id, 2);

  // 4. updateCustomMood NEVER downgrades kidsSafe even when edited on adult profile
  const created = await hKids.moods.createCustomMood("Cozy animals", "Cozy Critters", "all", true);
  assert.equal(created.ok, true);
  assert.equal(created.mood.kidsSafe, true);
  hKids.setViewer({ id: "v1", stremioId: "s1", kids: 0 });
  const edited = await hKids.moods.updateCustomMood(created.mood.id, { prompt: "Horror gore slasher", rebuild: true });
  assert.equal(edited.ok, true);
  assert.equal(edited.mood.kidsSafe, true, "kidsSafe mood stays kidsSafe on edit");
  assert.ok(!edited.mood.anyGenres.includes(27), "adult Horror never enters kidsSafe mood");

  // 5. Cached moodRows() re-runs veraKeep and fails closed in kids mode when veraKeep throws
  let keepCalls = 0;
  let throwKeep = false;
  const hFail = makeHarness({
    kids: 1,
    keepFn: async (list) => {
      keepCalls++;
      if (throwKeep) throw new Error("bridge offline");
      return list;
    },
  });
  hFail.storeData.set("v1:veraMoods", { v: 1, custom: [], favorites: [], pinnedHome: [{ id: "cozy", type: "movie", sort: "popular" }] });
  const r1 = await hFail.moods.moodRows();
  assert.equal(r1.rows.length, 1);
  const callsAfterFresh = keepCalls;
  // Second call hits 6h cache, MUST still invoke veraKeep!
  const r2 = await hFail.moods.moodRows();
  assert.ok(keepCalls > callsAfterFresh, "cached moodRows re-runs veraKeep");
  assert.equal(r2.rows.length, 1);
  // If veraKeep throws in kids mode on cached row -> fail closed (0 items, partial: true)
  throwKeep = true;
  const r3 = await hFail.moods.moodRows();
  assert.equal(r3.rows.length, 0, "fail-closed when veraKeep throws in kids mode");
  assert.equal(r3.partial, true);
});

test("Mood v2 NLP Pre-extractor, Live Keyword Resolver, Vote-floor maxVotes Precedence, Edit Cache Invalidation & Reverse Sort", async () => {
  const h = makeHarness({
    tmdbHandler: async (path, params) => {
      if (path === "search/keyword") {
        if (params.query === "submarine") return { results: [{ id: 339, name: "submarine" }] };
        return { results: [] };
      }
      if (path === "search/multi") {
        return { results: [{ id: 95396, media_type: "tv", name: "Severance", first_air_date: "2022-02-18", genre_ids: [18, 9648, 10765], adult: false }] };
      }
      if (path === "tv/95396/recommendations") {
        return { results: [{ id: 70523, name: "Dark", poster_path: "/dark.jpg", genre_ids: [18, 9648, 10765], first_air_date: "2017-12-01", original_language: "de", vote_average: 8.4, vote_count: 6000, popularity: 95 }] };
      }
      return undefined;
    },
  });

  // 1. Negations stripped BEFORE positive matching ("funny, not scary, no gore")
  const hints = h.ai.extractMoodHints("Submarine thriller like Severance, not scary, no romance, under 90 min, hidden gems");
  assert.ok(hints.excludeGenres.includes(27) && hints.excludeGenres.includes(10749), "negations parsed into excludeGenres");
  assert.equal(hints.length, "short");
  assert.equal(hints.obscurity, "gems");
  assert.ok(hints.seedQueries.includes("Severance"), "seed query extracted");
  assert.ok(hints.keywordTerms.includes("submarine"), "live keyword term extracted");

  // 2. Create custom mood attaches live keyword 339 + seed 95396, preserves exclusions
  const created = await h.moods.createCustomMood("Submarine mystery like Severance, not scary, hidden gems", "Deep Mystery", "all", false);
  assert.equal(created.ok, true);
  assert.ok(created.mood.keywords.includes(339), "live TMDB /search/keyword ID resolved");
  assert.ok(created.mood.seeds && created.mood.seeds.some((s) => s.id === 95396), "prompt seed resolved");
  assert.ok(created.mood.excludeGenres.includes(27) && !created.mood.anyGenres.includes(27), "Horror excluded & not in positive genres");

  // 3. maxVotes precedence: rated Hidden Gems keeps vote_count.gte <= 50 and vote_count.lte = 2500 (never 1500!)
  const gemsParams = h.moods.moodDiscoverParams({ ...h.search.defaults(), type: "movie", sort: "rated", rating: 7.5, maxVotes: 2500 }, 1);
  assert.equal(gemsParams["vote_count.lte"], 2500);
  assert.equal(gemsParams["vote_count.gte"], 50);

  // 4. Edit custom mood changes recipeSig and invalidates cached pools & Home rows
  h.moods.toggleMoodFavorite(created.mood.id);
  h.moods.toggleMoodPin(created.mood.id, { type: "all", sort: "popular" });
  const sigBefore = h.moods.moodRecipeSig(created.mood);
  const edited = await h.moods.updateCustomMood(created.mood.id, { length: "short", avoid: "no gore" });
  assert.equal(edited.ok, true);
  assert.equal(edited.mood.id, created.mood.id, "edit preserves id");
  assert.ok(edited.state.favorites.includes(created.mood.id), "edit preserves favorite");
  assert.ok(edited.state.pinnedHome.includes(created.mood.id), "edit preserves Home pin");
  assert.notEqual(h.moods.moodRecipeSig(edited.mood), sigBefore, "recipeSig changes after edit");

  // 5. Reverse sort STILL routes through runMoodBrowse (returns recipeSig & enforces exclusions)
  const filt = h.moods.moodToFilter(edited.mood, "movie", "rated", false, false);
  const revRes = await h.search.browse({ ...filt, ...filt.base, reverse: true }, 1);
  assert.ok(revRes.recipeSig && revRes.recipeSig.length > 10, "reverse sort still uses Mood v2 canonical path");
});

test("Mood v2 AniList GraphQL Lens: season-suffix TV matching (Attack on Titan 2020->2013), shared 429 cooldown, and Cross-DB tag deterministic ranking", async () => {
  let anilistCalls = 0;
  let force429 = false;
  const h = makeHarness({
    fetchHandler: async (url) => {
      if (String(url).includes("graphql.anilist.co")) {
        anilistCalls++;
        if (force429) return { ok: false, status: 429, json: async () => null };
        return {
          ok: true,
          status: 200,
          json: async () => ({
            data: {
              Page: {
                media: [{
                  id: 110277,
                  format: "TV",
                  startDate: { year: 2020 },
                  title: { english: "Attack on Titan Final Season", romaji: "Shingeki no Kyojin: The Final Season" },
                  genres: ["Action", "Drama"],
                  tags: [{ name: "Iyashikei", rank: 90, isMediaSpoiler: false }],
                  studios: { nodes: [{ name: "MAPPA" }] },
                }],
              },
            },
          }),
        };
      }
      return { ok: false, status: 404, json: async () => null };
    },
    tmdbHandler: async (path, params) => {
      if (path === "search/tv" && /attack on titan/i.test(params.query || "")) {
        return {
          results: [{
            id: 1429,
            name: "Attack on Titan",
            poster_path: "/aot.jpg",
            genre_ids: [16, 10759, 10765],
            first_air_date: "2013-04-07",
            original_language: "ja",
            vote_average: 8.7,
            vote_count: 6000,
            popularity: 120,
          }],
        };
      }
      return undefined;
    },
  });

  const animeMood = h.moods.moodById("anime-vibes", undefined, false);
  const rules = h.sources.buildGateRules(animeMood, { type: "series" }, { kids: false });
  const alRows = await h.sources.fetchAnilistCandidates(animeMood, rules, { deadline: Date.now() + 3000 });
  assert.equal(alRows.length, 1, "Attack on Titan Final Season (2020) matches TMDB 2013 series");
  assert.equal(alRows[0].t.id, 1429);
  assert.equal(anilistCalls, 1);

  // AniList tags were merged cleanly into veraTags via mergeTags()
  const cachedTag = h.tags.tagFor("series", 1429);
  assert.ok(cachedTag && cachedTag.tags.includes("Iyashikei"), "AniList tags merged into veraTags cache");

  // Cross-DB tag unique to another DB measurably changes rankMoodDeterministic ordering!
  h.tags.mergeTags("movie", 9002, "tvdb", ["Neo-Noir", "Detective", "Slow Burn"], "HBO");
  const batch = [
    { key: "movie:9001", media: "movie", t: { id: 9001, title: "Generic Film", genre_ids: [80, 9648], vote_average: 7.8, vote_count: 2000, popularity: 50, release_date: "2023-01-01", original_language: "en" } },
    { key: "movie:9002", media: "movie", t: { id: 9002, title: "TVDB Noir Gem", genre_ids: [80, 9648], vote_average: 7.8, vote_count: 2000, popularity: 50, release_date: "2023-01-01", original_language: "en" } },
  ];
  const noirMood = { id: "late-night", subgenres: ["noir", "slow-burn"], avoid: "" };
  const ranked = h.moods.rankMoodDeterministic(batch, noirMood, { clusters: [], topGenreIds: [], multiLangs: [] });
  assert.equal(ranked[0].t.id, 9002, "TVDB/cross-DB tag boosts matching candidate ahead of identical untagged title");

  // Shared 429 cooldown blocks follow-up AniList requests in both sources & tags
  force429 = true;
  h.sources.anilistListCache.clear();
  const r429 = await h.sources.fetchAnilistCandidates({ id: "custom_al", anilist: { genres: ["Mecha"], tags: [] } }, rules, { deadline: Date.now() + 3000 });
  assert.equal(r429.length, 0, "429 returns empty list cleanly");
  assert.equal(h.tags.anilistCanRequest(), false, "429 trips shared AniList cooldown on veraTags");
});

test("Mood v2 Sync Merge: cap 12 preserved for mixed-version safety, two-sided edits tie-break by updatedAt", () => {
  const plugin = read("dxbi.plugin.js");
  const start = plugin.indexOf("const syncMerge = {");
  const end = plugin.indexOf("\n  const cloudSync = {", start);
  const ctx = vm.createContext({ JSON, Object, Array, Map, Set, Number, String });
  const syncMerge = vm.runInContext(`${plugin.slice(start, end)}\n;syncMerge`, ctx);

  const base = {
    v: 1,
    custom: [{ id: "c1", name: "Noir", line: "Rainy noir", updatedAt: 1000 }],
    favorites: [],
    pinnedHome: [],
  };
  const mine = {
    v: 1,
    custom: [{ id: "c1", name: "Noir v2", line: "Rainy noir, no gore", updatedAt: 3000 }],
    favorites: [],
    pinnedHome: [{ id: "c1", type: "all", sort: "popular" }],
  };
  const theirs = {
    v: 1,
    custom: [{ id: "c1", name: "Noir old", line: "Rainy noir", updatedAt: 2000 }],
    favorites: ["c1"],
    pinnedHome: [],
  };
  const merged = syncMerge.moods(base, mine, theirs, true);
  assert.equal(merged.custom[0].name, "Noir v2", "newer updatedAt wins two-sided edit on same mood ID");
  assert.deepEqual([...merged.favorites], ["c1"], "other device's favorite preserved");
  assert.equal(merged.pinnedHome.length, 1, "local Home pin preserved");

  // Cap 12 enforced so older REV 117-169 clients never truncate & propagate deletes
  const big = Array.from({ length: 15 }, (_, i) => ({ id: `m${i}`, name: `Mood ${i}`, updatedAt: 1000 + i }));
  const capped = syncMerge.moods({ v: 1, custom: [] }, { v: 1, custom: big }, { v: 1, custom: [] }, false);
  assert.equal(capped.custom.length, 12, "cap stays 12");

  // Missing updatedAt (only createdAt) or far-future clock skew falls back to theirsNewer
  const skewBase = { v: 1, custom: [{ id: "c2", name: "Base", updatedAt: 1000 }] };
  const skewMine = { v: 1, custom: [{ id: "c2", name: "MineFuture", updatedAt: Date.now() + 10 * 86400000 }] };
  const skewTheirs = { v: 1, custom: [{ id: "c2", name: "TheirsValid", updatedAt: 2000 }] };
  const skewMerged = syncMerge.moods(skewBase, skewMine, skewTheirs, true);
  assert.equal(skewMerged.custom[0].name, "TheirsValid", "far-future updatedAt falls back to theirsNewer");

  const noUpdMine = { v: 1, custom: [{ id: "c2", name: "MineCreatedOnly", createdAt: 999999 }] };
  const noUpdTheirs = { v: 1, custom: [{ id: "c2", name: "TheirsNoUpd", createdAt: 100 }] };
  const noUpdMerged = syncMerge.moods(skewBase, noUpdMine, noUpdTheirs, true);
  assert.equal(noUpdMerged.custom[0].name, "TheirsNoUpd", "createdAt never acts as updatedAt tie-break");
});

test("Mood v2 Codex-review regressions: raw sort paging, fail-closed eligibility, adult built-ins, chip-only subgenres, edit preservation & deadlines", async () => {
  // 1. Raw sort ("rated") paginates past page 2 without stalling and fetches Discover page 2+
  const discoverPages = [];
  const h = makeHarness({
    tmdbHandler: async (path, params) => {
      if (path === "discover/movie") {
        const pg = Number(params.page) || 1;
        discoverPages.push(pg);
        return {
          total_pages: 5,
          total_results: 100,
          results: Array.from({ length: 20 }, (_, i) => ({
            id: pg * 100 + i + 1,
            title: `Rated Film ${pg}-${i + 1}`,
            poster_path: `/p${pg}_${i}.jpg`,
            genre_ids: [18, 878],
            release_date: "2022-01-01",
            original_language: "en",
            vote_average: 9.0 - ((pg - 1) * 20 + i) * 0.02,
            vote_count: 2000,
            popularity: 100 - i,
          })),
        };
      }
      return undefined;
    },
  });

  const mb = h.moods.moodById("mind-bending", undefined, false);
  // Adult Mind-bending must NOT apply kids genre bans (built-in kidsSafe only controls visibility!)
  const adultLenses = h.sources.moodToLenses(mb, { type: "movie" }, false);
  assert.ok(!adultLenses[0].excludeGenres.includes(53), "adult Mind-bending does NOT ban Thriller (53)");
  assert.ok(!adultLenses[0].excludeGenres.includes(27), "adult Mind-bending does NOT ban Horror (27)");

  // Rated sort pages 1, 2, 3 all return 20 items (no stall on "raw" tag!)
  const ratedFilter = { type: "movie", sort: "rated", reverse: false, hideWatched: false, mood: { id: "mind-bending", name: "Mind-bending" } };
  const rp1 = await h.search.browse(ratedFilter, 1);
  const rp2 = await h.search.browse(ratedFilter, 2);
  const rp3 = await h.search.browse(ratedFilter, 3);
  assert.equal(rp1.items.length, 20, "rated page 1 returns 20");
  assert.equal(rp2.items.length, 20, "rated page 2 returns 20");
  assert.equal(rp3.items.length, 20, "rated page 3 returns 20 (no raw stall!)");
  assert.ok(discoverPages.includes(3), "rated page 3 fetched Discover page 3");

  // 2. Eligibility fails closed on avoid text, unverified excluded keywords, and missing genres
  const goreRules = h.sources.buildGateRules({ excludeKeywords: [9840], avoid: "gore" }, { type: "movie" }, { kids: false });
  assert.equal(
    h.sources.candidateEligible({ key: "movie:77", media: "movie", source: "seed", t: { id: 77, title: "Slasher", overview: "Lots of gore and blood", genre_ids: [18] } }, goreRules),
    false,
    "cold-cache seed candidate matching avoid/unverified excludeKeywords is rejected",
  );
  const kidsRules = h.sources.buildGateRules({ id: "cozy" }, { type: "movie" }, { kids: true });
  assert.equal(
    h.sources.candidateEligible({ key: "movie:78", media: "movie", source: "discover", t: { id: 78, title: "Unknown Genres", genre_ids: [] } }, kidsRules),
    false,
    "missing genre_ids fails closed in kids mode",
  );

  // 3. Chip-only Courtroom subgenre builds Discover lens with verified courtroom keywords
  const courtMood = { id: "custom_court", custom: true, name: "Courtroom", subgenres: ["courtroom"], anyGenres: [18] };
  const courtLenses = h.sources.moodToLenses(courtMood, { type: "movie" }, false);
  assert.ok(courtLenses[0].keywords.includes(KW.courtroom) && courtLenses[0].keywords.includes(KW["courtroom drama"]));
  assert.equal(!!courtLenses[0].keepKeywords, false, "Courtroom can broaden when keyword coverage is sparse");

  // 4. Opposite viewerGenres (+28 vs -28) produce distinct recipeSigs
  const sigPlus = h.sources.moodRecipeSig(mb, { type: "movie", viewerGenres: { 28: 1 } });
  const sigMinus = h.sources.moodRecipeSig(mb, { type: "movie", viewerGenres: { 28: -1 } });
  assert.notEqual(sigPlus, sigMinus, "opposite viewerGenres produce distinct recipeSigs");

  // 5. Unknown/deleted explicit mood ID fails closed (no ad-hoc fallback)
  const deletedRes = await h.search.browse({ type: "movie", sort: "popular", mood: { id: "custom_deleted_999" } }, 1);
  assert.equal(deletedRes.items.length, 0, "deleted explicit mood ID returns empty (no ad-hoc fallback)");

  // 6. Partial TV edit preserves phone-picked seeds, subgenres & avoid during rebuild, and detects conflicts
  const seedMood = await h.moods.createCustomMood("Slow burn noir", "Noir Seed", "all", false, {
    seeds: [{ id: 95396, media: "tv", title: "Severance", genreIds: [18, 9648] }],
    subgenres: ["noir"],
    avoid: "no gore",
    rating: 7.0,
  });
  assert.equal(seedMood.ok, true);
  const tvEdit = await h.moods.updateCustomMood(seedMood.mood.id, { prompt: "Rainy slow burn noir", rebuild: true });
  assert.equal(tvEdit.ok, true);
  assert.ok(tvEdit.mood.seeds && tvEdit.mood.seeds.some((s) => s.id === 95396), "partial rebuild preserves phone-picked seeds");
  assert.ok(tvEdit.mood.subgenres && tvEdit.mood.subgenres.includes("noir"), "partial rebuild preserves phone-picked subgenres");
  assert.equal(tvEdit.mood.avoid, "no gore", "partial rebuild preserves avoid text");

  // 7. Delayed TMDB respects fetchMoodBatch0 deadline cleanly
  const slowH = makeHarness({
    tmdbHandler: async () => new Promise((resolve) => setTimeout(() => resolve({ results: [], total_pages: 1, total_results: 0 }), 2500)),
  });
  const t0 = Date.now();
  const slowB0 = await slowH.moods.fetchMoodBatch0(
    slowH.sources.moodToLenses(slowH.moods.moodById("feel-good", undefined, false), { type: "movie" }, false),
    { mood: slowH.moods.moodById("feel-good", undefined, false), deadline: Date.now() + 200 },
  );
  const elapsed = Date.now() - t0;
  assert.ok(elapsed < 1200, `delayed TMDB bounded by deadline (elapsed=${elapsed}ms)`);
  assert.equal(slowB0.timedOut, true, "delayed TMDB marks timedOut=true");
});

test("Mood v2 Claude-review regressions: cached Home language/decade rows survive, adult moodToFilter keeps Thriller & matches recipeSig, failed AniList not cached, baseUpdatedAt edit conflict, mergeTags preserves TTL", async () => {
  let failAl = true;
  let alHits = 0;
  const h = makeHarness({
    fetchHandler: async (url, init) => {
      if (String(url).includes("graphql.anilist.co")) {
        const bodyStr = init && init.body ? String(init.body) : "";
        if (!bodyStr.includes("Page(")) return { ok: false, status: 404, json: async () => null };
        alHits++;
        if (failAl) return { ok: false, status: 500, json: async () => null };
        return {
          ok: true,
          status: 200,
          json: async () => ({
            data: {
              Page: {
                media: [{
                  id: 21,
                  format: "TV",
                  startDate: { year: 1999 },
                  title: { english: "One Piece", romaji: "One Piece" },
                  genres: ["Action", "Adventure"],
                  tags: [{ name: "Pirates", rank: 90, isMediaSpoiler: false }],
                  studios: { nodes: [{ name: "Toei Animation" }] },
                }],
              },
            },
          }),
        };
      }
      return { ok: false, status: 404, json: async () => null };
    },
    tmdbHandler: async (path, params) => {
      if (path === "discover/movie" || path === "discover/tv") {
        return {
          total_pages: 1,
          total_results: 2,
          results: [{
            id: path === "discover/movie" ? 129 : 37854,
            title: "Spirited Away",
            name: "One Piece",
            poster_path: "/anime.jpg",
            genre_ids: [16, 10751],
            release_date: "2001-07-20",
            first_air_date: "1999-10-20",
            original_language: "ja",
            vote_average: 8.5,
            vote_count: 15000,
            popularity: 120,
          }],
        };
      }
      if (path === "search/tv" && /one piece/i.test(params.query || "")) {
        return {
          results: [{
            id: 37854,
            name: "One Piece",
            poster_path: "/op.jpg",
            genre_ids: [16, 10759],
            first_air_date: "1999-10-20",
            original_language: "ja",
            vote_average: 8.7,
            vote_count: 4500,
            popularity: 150,
          }],
        };
      }
      return undefined;
    },
  });

  // 1. H1: Pinned Anime vibes (languages: ["ja"]) survives cached Home moodRows() reload!
  h.moods.toggleMoodPin("anime-vibes", { type: "all", sort: "popular" });
  const coldRows = await h.moods.moodRows();
  assert.equal(coldRows.rows.length, 1, "cold Anime vibes Home row built");
  assert.ok(coldRows.rows[0].items.length > 0, "cold row has anime items");
  const warmRows = await h.moods.moodRows();
  assert.equal(warmRows.rows.length, 1, "cached Anime vibes Home row is NOT emptied on 2nd load");
  assert.ok(warmRows.rows[0].items.length > 0, "cached row retains anime items with lang/date");

  // 2. M2: Adult moodToFilter on built-in Adrenaline keeps Thriller (53) and Mind-bending matches moodsState recipeSig
  const adr = h.moods.moodById("adrenaline", undefined, false);
  const mfAdr = h.moods.moodToFilter(adr, "all", "popular", false, false);
  assert.ok(mfAdr.base.anyGenres.includes(53), "adult Adrenaline moodToFilter keeps Thriller (53)");
  const mb = h.moods.moodById("mind-bending", undefined, false);
  const mf = h.moods.moodToFilter(mb, "all", "popular", false, false);
  const stateMb = h.moods.moodsState().builtins.find((b) => b.id === "mind-bending");
  assert.equal(mf.base.mood.recipeSig, stateMb.recipeSig, "moodToFilter and moodsState produce identical recipeSig");

  // 3. M3: Failed AniList 500 does NOT cache an empty list for 30 minutes
  alHits = 0;
  const rules = h.sources.buildGateRules(h.moods.moodById("anime-vibes", undefined, false), { type: "series" }, { kids: false });
  const failedAl = await h.sources.fetchAnilistCandidates(h.moods.moodById("anime-vibes", undefined, false), rules, { deadline: Date.now() + 2000 });
  assert.equal(failedAl.length, 0);
  assert.equal(h.sources.anilistListCache.size, 0, "failed AniList 500 is NOT cached in anilistListCache");
  failAl = false;
  const okAl = await h.sources.fetchAnilistCandidates(h.moods.moodById("anime-vibes", undefined, false), rules, { deadline: Date.now() + 2000 });
  assert.equal(okAl.length, 1, "retry after AniList 500 succeeds instead of hitting a poisoned 30m cache");
  assert.equal(alHits, 2);

  // 4. M4: updateCustomMood rejects stale baseUpdatedAt with reason="conflict"
  const c = await h.moods.createCustomMood("Cozy sci-fi", "Cozy Sci-Fi", "all", false);
  assert.equal(c.ok, true);
  const conflictRes = await h.moods.updateCustomMood(c.mood.id, { prompt: "Stale edit", baseUpdatedAt: c.mood.updatedAt - 1 });
  assert.equal(conflictRes.ok, false);
  assert.equal(conflictRes.reason, "conflict", "stale baseUpdatedAt rejected with conflict");

  // 5. L9: mergeTags preserves existing entry's original `at` timestamp so TTL still expires
  const oldAt = Date.now() - 10 * 86400000;
  const tagStore = h.tags.readTags();
  tagStore.items["tv/37854"] = { at: oldAt, net: "", tags: ["Adventure"] };
  h.tags.saveTags(tagStore);
  h.tags.mergeTags("series", 37854, "anilist", ["Pirates"], "Toei");
  const afterMerge = h.tags.readTags().items["tv/37854"];
  assert.equal(afterMerge.at, oldAt, "mergeTags preserves original `at` timestamp");
  assert.ok(afterMerge.tags.includes("Pirates"));
});

test("Mood v2 Claude Round 2 regressions: aborted pool revives on return to mood A, evicted pool serves page 2 cleanly without skipping", async () => {
  const h = makeHarness({
    tmdbHandler: async (path, params) => {
      if (path === "discover/movie") {
        const pg = Number(params.page) || 1;
        return {
          total_pages: 5,
          total_results: 100,
          results: Array.from({ length: 20 }, (_, i) => ({
            id: pg * 100 + i + 1,
            title: `Movie ${pg}-${i + 1}`,
            poster_path: `/m${pg}_${i}.jpg`,
            genre_ids: [18, 878, 35],
            release_date: "2022-01-01",
            original_language: "en",
            vote_average: 8.5 - ((pg - 1) * 20 + i) * 0.01,
            vote_count: 2000,
            popularity: 100 - i,
          })),
        };
      }
      return undefined;
    },
  });

  // 1. H1: Open Mood A p1 -> open Mood B p1 (marks A aborted) -> return to Mood A p3 (past 40-item buffer)
  const moodA = { type: "movie", sort: "rated", reverse: false, hideWatched: false, mood: { id: "mind-bending", name: "Mind-bending" } };
  const moodB = { type: "movie", sort: "rated", reverse: false, hideWatched: false, mood: { id: "feel-good", name: "Feel-good" } };
  const a1 = await h.search.browse(moodA, 1);
  assert.equal(a1.items.length, 20);
  await h.search.browse(moodB, 1);
  // Mood A's pool is now marked aborted; returning to Mood A and paging past its 40-item buffer must revive & prefetch!
  const a2 = await h.search.browse(moodA, 2);
  const a3 = await h.search.browse(moodA, 3);
  assert.equal(a2.items.length, 20, "Mood A page 2 returns 20 after visiting Mood B");
  assert.equal(a3.items.length, 20, "Mood A page 3 revives aborted pool and prefetches 20 (no empty-page spinner loop)");

  // 2. M1: Evict all pools, then request page 2 -> must return real page 2 items (not page 1 duplicates!)
  h.moods.moodPools.clear();
  const afterEvictP2 = await h.search.browse(moodA, 2);
  assert.equal(afterEvictP2.items.length, 20);
  assert.notEqual(afterEvictP2.items[0].id, a1.items[0].id, "evicted pool page 2 returns real page 2 titles, not page 1 duplicates");
  assert.equal(afterEvictP2.items[0].id, a2.items[0].id, "evicted pool page 2 aligns with page 2 offset");
});

const plain = (value) => JSON.parse(JSON.stringify(value));

function moodTitle(id, media = "movie", genres = [35, 10751], extra = {}) {
  return {
    id,
    [media === "movie" ? "title" : "name"]: `Title ${id}`,
    [media === "movie" ? "release_date" : "first_air_date"]: "2020-05-01",
    poster_path: "/poster.jpg",
    genre_ids: genres,
    original_language: "en",
    vote_average: 7.8,
    vote_count: 500,
    popularity: 20,
    ...extra,
  };
}

test("Mood v2.1 uses the verified registry across built-ins, decisions, and subgenres", () => {
  const { moods, ai } = makeHarness();
  const ids = new Set(Object.values(KW));
  const banned = new Set([9714, 393, 10714, 158718, 207317, 409, 10183, 128, 9826, 10364, 310]);
  const base = Object.values(moods.BUILTIN_MOODS).flatMap((m) => [m, ...(m.lenses || [])]);
  const used = [
    ...base.flatMap((m) => [...(m.keywords || []), ...(m.tvKeywords || [])]),
    ...Object.values(ai.MOOD_KEYWORDS).flatMap((m) => m.ids),
    ...Object.values(veraGenres.SUBGENRES).flatMap((m) => [...(m.tmdbKeywords || []), ...(m.discoverKeywords || [])]),
  ];
  assert.ok(used.length > 100);
  for (const id of used) {
    assert.ok(ids.has(id), `unregistered keyword ${id}`);
    assert.ok(!banned.has(id), `banned keyword ${id}`);
  }
  for (const key of ["courtroom", "satire"]) {
    assert.ok(!veraGenres.SUBGENRES[key].tmdbKeywords.includes(KW.politics));
    assert.ok(!veraGenres.SUBGENRES[key].tmdbKeywords.includes(KW.conspiracy));
  }
  const anime = moods.BUILTIN_MOODS.find((m) => m.id === "anime-vibes");
  assert.equal(anime.rating, 6.0);
  assert.equal(anime.subgenres, undefined);
});

test("Offline mood prompts keep media anchors, ignore seed titles for NLP, and look up concrete terms exactly", async () => {
  const h = makeHarness({ tmdbHandler: (path, p) => path === "search/keyword" ? {
    results: p.query === "submarine" ? [{ id: 1, name: "submarine thriller" }, { id: 339, name: "submarine" }]
      : [{ id: 6270, name: "high school" }],
  } : undefined });
  const anime = await h.ai.buildCustomMood("Cozy isekai anime", { type: "all" });
  assert.deepEqual(anime.genres, { 16: 1 });
  assert.deepEqual(anime.anyGenres, [16]);
  assert.deepEqual(anime.languages, ["ja"]);
  const animeRules = h.sources.buildGateRules(anime);
  assert.equal(h.sources.candidateEligible({ media: "movie", source: "seed", t: moodTitle(1, "movie", [12], { original_language: "ja" }) }, animeRules), false);
  const horror = await h.ai.buildCustomMood("Spooky slasher", { type: "all" });
  assert.deepEqual(horror.genres, { 27: 1 });
  assert.deepEqual(horror.anyGenres, [27]);
  const horrorTv = h.sources.moodToLenses(horror, { type: "series" })[0];
  assert.deepEqual(plain(horrorTv.anyGenres), [10765, 9648]);
  assert.equal(horrorTv.keepKeywords, true);
  assert.ok(horrorTv.keywords.includes(KW["supernatural horror"]));
  const docs = await h.ai.buildCustomMood("True crime docuseries", { type: "all" });
  assert.deepEqual(docs.genres, { 99: 1 });
  assert.deepEqual(docs.anyGenres, [99]);
  const negated = await h.ai.buildCustomMood("Not scary comedy", { type: "all" });
  assert.ok(negated.anyGenres.includes(35));
  assert.ok(negated.excludeGenres.includes(27));
  assert.ok(!h.ai.buildCustomMoodOffline("Dark thriller like Funny Games").anyGenres.includes(35));
  assert.ok(h.ai.buildCustomMoodOffline("I feel like watching comedy").anyGenres.includes(35));
  const hints = h.ai.extractMoodHints("Dark warm high slow submarine mystery like Severance");
  assert.deepEqual(hints.seedQueries, ["Severance"]);
  assert.deepEqual(hints.keywordTerms, ["submarine"]);
  assert.deepEqual(plain(await h.sources.resolveTmdbKeywords(["high", "submarine"])), [339]);
  const noCousin = h.ai.normalizeCustomMood({ anyGenres: [10749], excludeGenres: [18] }, "Romance", { type: "all" });
  assert.deepEqual(noCousin.anyGenres, [10749]);
  assert.equal(noCousin.tvGenres, undefined);
});

test("Subgenres retain their TV constraint and keywords, while company and network moods expose supported tabs", async () => {
  const h = makeHarness();
  const sub = h.ai.normalizeCustomMood({ subgenres: ["courtroom", "hallucinated"], keywords: [KW.lawyer] }, "", { type: "all" });
  assert.deepEqual(sub.subgenres, ["courtroom"]);
  assert.ok(sub.anyGenres.includes(18));
  const tv = h.sources.moodToLenses(sub, { type: "series" })[0];
  assert.ok(tv.anyGenres.includes(18));
  assert.ok(tv.keywords.includes(KW.courtroom) && tv.keywords.includes(KW.lawyer));
  assert.equal(!!tv.keepKeywords, false);
  const company = (await h.moods.createCustomMood("Comedy", "", "all", false, { companies: [1, 2] })).mood;
  const network = (await h.moods.createCustomMood("Comedy", "", "all", false, { networks: [3, 4] })).mood;
  const state = h.moods.moodsState();
  for (const [mood, type, media, param, ids] of [[company, "movie", "movie", "with_companies", "1|2"], [network, "series", "tv", "with_networks", "3|4"]]) {
    const entry = state.custom.find((item) => item.id === mood.id);
    assert.equal(entry.supportsMovies, type === "movie");
    assert.equal(entry.supportsSeries, type === "series");
    const filter = h.moods.moodToFilter(mood, type === "movie" ? "series" : "movie");
    assert.equal(filter.type, type);
    const browse = await h.search.browse({ ...filter.base, type: "all" }, 1);
    assert.deepEqual(plain(browse.types), [type]);
    const lenses = h.sources.moodToLenses(mood, { type: "all" });
    assert.ok(lenses.length && lenses.every((l) => l.media === media));
    assert.ok(h.tmdbCalls.some((c) => c.path === "discover/" + media && c.params[param] === ids));
  }
});

test("Editing an inferred prompt rebuilds its recipe and preserves explicit or legacy fine-tuning", async () => {
  const { moods } = makeHarness();
  const seeds = [{ id: 20, media: "tv", title: "Picked Seed", genreIds: [18] }];
  const initial = (await moods.createCustomMood("90s Korean thriller, no romance", "", "all", false,
    { seeds, palette: "coral", rating: 6.5, length: "long" })).mood;
  assert.deepEqual(plain(initial.languages), ["ko"]);
  assert.deepEqual(plain(initial.decades), [1990]);
  assert.deepEqual(plain(initial.manualKeys).sort(), ["length", "palette", "rating", "seeds"]);
  const edited = (await moods.updateCustomMood(initial.id, { prompt: "2020s French cozy comedy" })).mood;
  assert.equal(edited.id, initial.id);
  assert.deepEqual(plain(edited.languages), ["fr"]);
  assert.deepEqual(plain(edited.decades), [2020]);
  assert.equal(edited.rating, 6.5);
  assert.equal(edited.palette, "coral");
  assert.equal(edited.length, "long");
  assert.equal(edited.seeds[0].id, 20);
  assert.ok(!edited.excludeGenres?.includes(10749));
  const legacy = { ...initial };
  delete legacy.manualKeys;
  moods.saveMoodsRaw({ ...moods.readMoodsRaw(), custom: [legacy] });
  const rebuilt = (await moods.updateCustomMood(legacy.id, { prompt: "2020s French cozy comedy" })).mood;
  assert.equal(rebuilt.seeds[0].id, 20);
  assert.equal(rebuilt.palette, "coral");
  assert.equal(rebuilt.length, undefined);
  assert.notEqual(rebuilt.rating, 6.5);
});

test("Mood OR constraints survive viewer AND genres and eligibility uses word boundaries and title age", () => {
  const h = makeHarness();
  const narrow = { anyGenres: [35, 18], avoid: "war", rating: 7, minAgeDays: 365 };
  const eff = { type: "movie", viewerGenres: { 16: 1 } };
  const lenses = h.sources.moodToLenses(narrow, eff);
  assert.deepEqual(Array.from(lenses, (l) => h.search.params(l, 1).with_genres).sort(), ["16,18", "16,35"]);
  const wide = { ...narrow, anyGenres: [35, 18, 9648, 878] };
  const lens = h.sources.moodToLenses(wide, eff)[0];
  assert.equal(h.search.params(lens, 1).with_genres, "16");
  assert.deepEqual(plain(lens.requiredAnyGenres), wide.anyGenres);
  const rules = h.sources.buildGateRules(wide, eff);
  const check = (genres, extra) => h.sources.candidateEligible({
    media: "movie", lensId: lens.id, requiredAnyGenres: lens.requiredAnyGenres, source: "discover",
    t: moodTitle(1, "movie", genres, extra),
  }, rules);
  assert.equal(check([35, 16], { title: "A warm award winner" }), true);
  assert.equal(check([35, 16], { title: "A war story" }), false);
  assert.equal(check([16], {}), false);
  assert.equal(check([35, 16], { release_date: new Date().toISOString().slice(0, 10) }), false);
  assert.equal(check([35, 16], { release_date: "" }), false);
  assert.equal(check([35, 16], { vote_average: 0 }), false);
  assert.equal(check([35, 16], { vote_count: 1 }), false);
  const paired = { genres: { 12: 1, 28: -1 }, anyGenres: [12] };
  const pairedLens = h.sources.moodToLenses(paired, { type: "series" })[0];
  assert.ok(!pairedLens.excludeGenres.includes(10759));
  assert.equal(h.search.params(pairedLens, 1).with_genres, "10759");
});

test("Batch zero keeps the exact keyword hits first, balances media, and counts each media's largest total", async () => {
  const h = makeHarness({ tmdbHandler: (path, p) => {
    if (!path.startsWith("discover/")) return undefined;
    const media = path.slice(9);
    const base = p.with_keywords ? 100 : media === "tv" ? 300 : p.with_genres === "16" ? 200 : 500;
    const count = p.with_keywords ? 1 : 20;
    return { total_pages: 1, total_results: base, results: Array.from({ length: count }, (_, i) => moodTitle(base + i, media)) };
  }});
  const mood = { lenses: [
    { id: "exact", media: "movie", genres: { 35: 1 }, keywords: [KW.heartwarming] },
    { id: "animation", media: "movie", genres: { 16: 1 } },
    { id: "series", media: "tv", genres: { 35: 1 } },
  ] };
  const all = await h.moods.fetchMoodBatch0(h.sources.moodToLenses(mood, {}), { mood, targetSize: 20 });
  assert.equal(all.batch[0].t.id, 100);
  assert.equal(all.batch.filter((row) => row.media === "movie").length, 10);
  assert.equal(all.batch.filter((row) => row.media === "tv").length, 10);
  assert.equal(all.rawTotal, 800);
  assert.ok(h.tmdbCalls.some((c) => c.path === "discover/movie" && c.params["vote_count.gte"] === 150));
  assert.ok(h.tmdbCalls.some((c) => c.path === "discover/tv" && c.params["vote_count.gte"] === 50 && c.params.sort_by === "vote_average.desc"));
  const films = await h.moods.fetchMoodBatch0(h.sources.moodToLenses(mood, { type: "movie" }), { mood, eff: { type: "movie" } });
  assert.equal(films.batch[0].t.id, 100);
  assert.equal(films.rawTotal, 500);
});

test("Hidden gems use a year cutoff and deterministic Mood fit outranks bounded taste and popularity", () => {
  const { moods, ctx, search } = makeHarness();
  const hidden = moods.BUILTIN_MOODS.find((m) => m.id === "hidden-gems");
  assert.equal(hidden.minAgeDays, 365);
  assert.ok(hidden.lenses.every((lens) => lens.minAgeDays === 365));
  const date = new Date(Date.now() - 365 * 86400000).toISOString().slice(0, 10);
  assert.equal(search.params({ type: "movie", minAgeDays: 365 }, 1)["primary_release_date.lte"], date);
  for (const [type, recent, rated, softRated] of [["movie", 25, 150, 10], ["series", 10, 50, 5]]) {
    const side = { type, rating: 7 };
    assert.equal(moods.moodDiscoverParams(side, 1, { slice: "recent" })["vote_count.gte"], recent);
    assert.equal(moods.moodDiscoverParams(side, 1, { slice: "rated" })["vote_count.gte"], rated);
    assert.equal(moods.moodDiscoverParams({ ...side, maxVotes: 12 }, 1, { slice: "rated" })["vote_count.gte"], 12);
    assert.equal(moods.moodDiscoverParams({ ...side, sort: "newest" }, 1, { softVotes: false })["vote_count.gte"], softRated);
    assert.equal(moods.moodDiscoverParams({ type, rating: 0, sort: "newest" }, 1, { softVotes: false })["vote_count.gte"], undefined);
  }
  const film = (id, genre, popularity) => ({ key: "movie:" + id, media: "movie", t: moodTitle(id, "movie", [genre], { popularity }) });
  const movieMood = { obscurity: "gems", anyGenres: [9648] };
  const matching = film(1, 9648, 1);
  const offMood = film(2, 35, 10000);
  const taste = { topGenreIds: [35], negGenres: new Map([[9648, 3]]) };
  let slate;
  const realOptimizer = ctx.veraTaste.tasteOptimizeSlate;
  ctx.veraTaste.tasteOptimizeSlate = (scored, opts) => { slate = scored; return realOptimizer.call(ctx.veraTaste, scored, opts); };
  assert.equal(moods.rankMoodDeterministic([offMood, matching], movieMood, taste)[0].key, matching.key);
  const fit = ctx.veraTaste.tasteMultiInterestFit;
  ctx.veraTaste.tasteMultiInterestFit = () => ({ score: 100 });
  moods.rankMoodDeterministic([matching, offMood], movieMood, taste);
  const high = slate[0].rel;
  ctx.veraTaste.tasteMultiInterestFit = () => ({ score: -100 });
  moods.rankMoodDeterministic([matching, offMood], movieMood, taste);
  assert.ok(Math.abs(high / slate[0].rel - 1.18 / 0.85) < 1e-10);
  ctx.veraTaste.tasteMultiInterestFit = fit;
});

test("Mood blend keeps strong matches above unscored titles and drops wrong vibe above its floor", () => {
  const { ai } = makeHarness();
  const candidates = Array.from({ length: 5 }, (_, id) => ({ key: "movie:" + id, media: "movie", t: moodTitle(id + 1) }));
  const scored = new Map([
    [candidates[3].key, { score: 0, p0: 0.9, conf: 1 }],
    [candidates[4].key, { score: 2, p0: 0, conf: 0.25 }],
  ]);
  const ranked = ai.blendMood(candidates, scored);
  assert.equal(ranked.list[0].key, candidates[4].key);
  assert.ok(!ranked.list.includes(candidates[3]));
  for (const c of candidates.slice(0, 3)) scored.set(c.key, { score: 0, p0: 1, conf: 1 });
  const floor = ai.blendMood(candidates, scored);
  assert.equal(floor.list.length, 3);
  assert.equal(floor.list[0].key, candidates[4].key);
});

test("Home runs all Mood lenses and seeds, shares Browse's AI hash, and can still serve legacy vote metadata", async () => {
  const h = makeHarness({
    aiKey: "fixture",
    tmdbHandler: (path) => {
      if (path === "movie/25/recommendations") return { results: [moodTitle(900, "movie", [35, 10751])] };
      if (path === "discover/movie" || path === "discover/tv") {
        const media = path.slice(9);
        const genres = [16, 35, 10751];
        const base = media === "movie" ? 500 : 700;
        return { total_pages: 1, total_results: 20, results: Array.from({ length: 20 }, (_, i) => moodTitle(base + i, media, genres)) };
      }
    },
  });
  const original = h.moods.BUILTIN_MOODS.find((m) => m.id === "cozy");
  const mood = {
    ...plain(original), id: "custom_cozy", custom: true,
    seeds: [{ id: 25, media: "movie", title: "Picked", genreIds: [35] }],
  };
  h.moods.saveMoodsRaw({ custom: [mood], pinnedHome: [{ id: mood.id, type: "all", sort: "popular" }], favorites: [] });
  const rankInputs = [];
  h.ai.rerankMood = async (_mood, list, _taste, opts) => {
    rankInputs.push({ keys: Array.from(list, (row) => row.key), filterHash: opts.filterHash, kids: opts.kids });
    return { list, applied: true };
  };
  const home = await h.moods.moodRows();
  assert.equal(home.rows.length, 1);
  assert.ok(rankInputs[0].keys.includes("movie:900"));
  assert.ok(h.tmdbCalls.some((call) => call.path === "discover/movie" && call.params.with_genres === "16,10751"));
  assert.ok(h.tmdbCalls.some((call) => call.path === "discover/movie" && call.params.with_genres === "35|18|10751"));
  const filter = h.moods.moodToFilter(mood, "all", "popular", true, false);
  const browse = await h.search.browse({ ...filter.base, type: filter.type, hideWatched: true }, 1);
  assert.ok(browse.items.length);
  assert.equal(rankInputs[0].filterHash, rankInputs[1].filterHash);
  assert.equal(rankInputs[0].kids, 0);
  assert.equal(rankInputs[1].kids, 0);
  const stored = JSON.parse(h.storage.get("vera.moodRowCache"));
  const [cacheKey, entry] = Object.entries(stored.items)[0];
  assert.ok(entry.items.every((item) => item.voteAverage === 7.8 && item.voteCount === 500));
  for (const item of entry.items) {
    delete item.voteAverage;
    delete item.voteCount;
  }
  h.storage.set("vera.moodRowCache", JSON.stringify({ ...stored, items: { [cacheKey]: entry } }));
  const callCount = h.tmdbCalls.length;
  const fromLegacy = await h.moods.moodRows();
  assert.deepEqual(plain(fromLegacy.rows[0].items.map((item) => item.id)), plain(home.rows[0].items.map((item) => item.id)));
  assert.equal(h.tmdbCalls.length, callCount);
});

test("Rated Newest soft-vote retry keeps minimal vote floor and Together stamps kidsOnly", () => {
  const h = makeHarness();
  const ratedMovie = h.moods.moodDiscoverParams({ type: "movie", sort: "newest", rating: 6.5 }, 1, { softVotes: false });
  const ratedTv = h.moods.moodDiscoverParams({ type: "series", sort: "newest", rating: 6.5 }, 1, { softVotes: false });
  const unratedMovie = h.moods.moodDiscoverParams({ type: "movie", sort: "newest", rating: 0 }, 1, { softVotes: false });
  assert.equal(ratedMovie["vote_count.gte"], 10);
  assert.equal(ratedTv["vote_count.gte"], 5);
  assert.equal(unratedMovie["vote_count.gte"], undefined);

  const hk = makeHarness({ kids: true });
  const st = hk.moods.moodsState();
  const together = st.builtins.find((m) => m.id === "together");
  assert.equal(together?.kidsOnly, true);
  const f = hk.moods.moodToFilter(hk.moods.moodById("together", undefined, true), "all", "popular", false, true);
  assert.equal(f.base.mood.kidsOnly, true);
  assert.equal(f.base.mood.kidsSafe, true);
});

test("Mood paging records rejected batch and prefetch candidates as seen", async () => {
  const h = makeHarness({ aiKey: "fixture" });
  const mood = (await h.moods.createCustomMood("Comedy", "", "movie")).mood;
  const droppedByRank = [];
  h.ai.rerankMood = async (_m, rows) => {
    droppedByRank.push(rows[0].key);
    return { list: rows.slice(1), applied: true };
  };
  const filter = h.moods.moodToFilter(mood, "movie");
  const raw = { ...filter.base, type: "movie", hideWatched: true };
  const first = await h.search.browse(raw, 1);
  const stream = [...h.moods.moodPools.values()][0];
  assert.ok(first.items.length);
  assert.ok(droppedByRank.length);
  await stream.prefetch;
  if (!stream.exhausted && droppedByRank.length < 2) {
    const poolKey = [...h.moods.moodPools.keys()][0];
    h.moods.startMoodPrefetch(stream, poolKey);
    await stream.prefetch;
  }
  assert.ok(droppedByRank.length >= 2);
  for (const key of droppedByRank) {
    assert.ok(stream.seenKeys.has(key));
    assert.ok(!stream.ranked.some((row) => row.key === key));
  }
});

test("REV 174: fit first holds in the final order when diversity treats the titles alike (MoodSpec moodRel_fit_first_exact)", () => {
  const { moods, ctx } = makeHarness();
  // JS priors are the exact fractions MoodSpec's popPriorNum / posPriorNum describe.
  const popNum = (m, d) => 975 * 55 * d + 25 * Math.min(55 * d, m);
  for (const [m, d] of [[0, 1], [39, 10], [20, 1], [55, 1], [5000, 1]]) {
    assert.ok(Math.abs(moods.moodPopPrior(m / d) - popNum(m, d) / (55000 * d)) < 1e-12, `pop ${m}/${d}`);
  }
  const posNum = (idx, D) => 1000 * D - Math.min(25 * D, 50 * idx);
  for (const [idx, n] of [[0, 3], [2, 3], [7, 40], [99, 100]]) {
    const D = Math.max(20, 2 * n);
    assert.ok(Math.abs(moods.moodPosPrior(idx, n) - posNum(idx, D) / (1000 * D)) < 1e-12, `pos ${idx}/${n}`);
  }
  // The smallest fit step (1.28 -> 1.35): a huge, first-listed 1.28 title, an unrelated title placed between,
  // and an obscure, last-listed 1.35 title. The unrelated one shares no genre with either, so the diversity
  // pass penalises both alike and fit decides their final order.
  const mood = { anyGenres: [18], subgenres: ["noir"] };
  const loose = { key: "movie:11", media: "movie", t: moodTitle(11, "movie", [18, 10749], { popularity: 9000, vote_count: 900 }) };
  const other = { key: "movie:12", media: "movie", t: moodTitle(12, "movie", [99], { popularity: 40, vote_count: 900 }) };
  const fits = { key: "movie:13", media: "movie", t: moodTitle(13, "movie", [18, 80], { popularity: 1, vote_count: 900 }) };
  let slate;
  const realOptimizer = ctx.veraTaste.tasteOptimizeSlate;
  ctx.veraTaste.tasteOptimizeSlate = (scored, opts) => { slate = scored; return realOptimizer.call(ctx.veraTaste, scored, opts); };
  const ranked = moods.rankMoodDeterministic([loose, other, fits], mood, { clusters: [], topGenreIds: [], multiLangs: [] }).map((r) => r.key);
  ctx.veraTaste.tasteOptimizeSlate = realOptimizer;
  const rel = (k) => slate.find((x) => x.row.key === k).rel;
  const ratio = rel(fits.key) / rel(loose.key);
  // (the 1.35 vs 1.28 step, less at most the priors' 0.950625)
  assert.ok(ratio > 1 && ratio <= 1.35 / 1.28 + 1e-9 && ratio >= (1.35 / 1.28) * 0.950625 - 1e-9, `fit step ${ratio}`);
  assert.ok(ranked.indexOf(fits.key) < ranked.indexOf(loose.key), `final order ${ranked.join(",")}`);
});

test("REV 174: Mood ranking puts fit first; popularity and source order stay bounded tie-breakers (MoodSpec section 7)", () => {
  const { moods, ctx } = makeHarness();
  // Mirrors popPriorMilli / posPriorMilli: each prior stays in [0.975, 1].
  for (const pop of [0, 1, 3.9, 20, 55, 56, 5000]) {
    const p = moods.moodPopPrior(pop);
    assert.ok(p >= 0.975 && p <= 1, `pop prior ${pop}`);
  }
  assert.equal(moods.moodPopPrior(0), 0.975);
  assert.equal(moods.moodPopPrior(5000), 1);
  for (const [idx, n] of [[0, 1], [5, 10], [99, 100], [500, 20]]) {
    const p = moods.moodPosPrior(idx, n);
    assert.ok(p >= 0.975 && p <= 1, `pos prior ${idx}/${n}`);
  }
  assert.equal(moods.moodPosPrior(0, 50), 1);

  let slate;
  const realOptimizer = ctx.veraTaste.tasteOptimizeSlate;
  ctx.veraTaste.tasteOptimizeSlate = (scored, opts) => { slate = scored; return realOptimizer.call(ctx.veraTaste, scored, opts); };
  // A huge, first-listed show that only loosely fits vs. an obscure, last-listed one that fully fits.
  const mood = { anyGenres: [9648], subgenres: [] };
  const filler = Array.from({ length: 18 }, (_, i) => ({ key: "movie:" + (500 + i), media: "movie", t: moodTitle(500 + i, "movie", [99], { popularity: 30, vote_count: 900 }) }));
  const loose = { key: "movie:1", media: "movie", t: moodTitle(1, "movie", [35], { popularity: 9000, vote_count: 900 }) };
  const fits = { key: "movie:2", media: "movie", t: moodTitle(2, "movie", [9648], { popularity: 5, vote_count: 900 }) };
  const ranked = moods.rankMoodDeterministic([loose, ...filler, fits], mood, { clusters: [], topGenreIds: [], multiLangs: [] });
  assert.equal(ranked[0].key, fits.key, "the title that fits beats the popular one that does not");
  const rel = (k) => slate.find((x) => x.row.key === k).rel;
  // Popularity + position together move rel by at most 0.975^2 = 0.950625.
  assert.ok(rel(fits.key) / rel(loose.key) >= (1.28 / 0.75) * 0.950625 - 1e-9);

  // Same fit, same rating: popularity and position only nudge (together within 1 / 0.950625).
  const a = { key: "movie:3", media: "movie", t: moodTitle(3, "movie", [9648], { popularity: 9000, vote_count: 900 }) };
  const b = { key: "movie:4", media: "movie", t: moodTitle(4, "movie", [9648], { popularity: 5, vote_count: 900 }) };
  moods.rankMoodDeterministic([a, b], mood, { clusters: [], topGenreIds: [], multiLangs: [] });
  const ratio = rel(a.key) / rel(b.key);
  assert.ok(ratio > 1 && ratio <= 1 / 0.950625 + 1e-9, `popularity nudge ${ratio}`);
  ctx.veraTaste.tasteOptimizeSlate = realOptimizer;
});

test("REV 175: a mood grid's Most watched asks TMDB for vote counts and orders the merge by votes, not popularity", async () => {
  const sortBys = new Set();
  // (votes and popularity disagree: votes run 1..4, popularity the other way round, with 2 and 3 swapped)
  const pops = { 1: 40, 2: 20, 3: 30, 4: 10 };
  const h = makeHarness({ tmdbHandler: (path, p) => {
    if (!path.startsWith("discover/")) return undefined;
    sortBys.add(p.sort_by);
    const media = path.slice(9);
    return { total_pages: 1, total_results: 4, results: [1, 2, 3, 4].map((n) => moodTitle((media === "tv" ? 900 : 100) + n, media, [35, 10751], { vote_count: n * 1000, popularity: pops[n] })) };
  }});
  const filter = { type: "movie", sort: "votes", reverse: false, hideWatched: false, mood: { id: "feel-good", name: "Feel-good" } };
  const lens = h.sources.moodToLenses(h.moods.moodById("feel-good", undefined, false), { type: "movie", sort: "votes" }, false)[0];
  assert.equal(lens.sort, "votes");
  assert.equal(h.search.params(lens, 1).sort_by, "vote_count.desc");
  const res = await h.search.browse(filter, 1);
  assert.ok(sortBys.has("vote_count.desc"), `asked ${[...sortBys]}`);
  assert.ok(!sortBys.has("popularity.desc"), `asked ${[...sortBys]}`);
  const order = (items) => items.map((it) => String(it.name || it.title)).filter((n) => /^Title 10\d$/.test(n));
  assert.deepEqual(order(res.items), ["Title 104", "Title 103", "Title 102", "Title 101"]);
  const rev = await h.search.browse({ ...filter, reverse: true }, 1);
  assert.deepEqual(order(rev.items), ["Title 101", "Title 102", "Title 103", "Title 104"]);
  const rows = [{ key: "a", t: { vote_count: 1, popularity: 9 } }, { key: "b", t: { vote_count: 3, popularity: 1 } }, { key: "c", t: { vote_count: 2, popularity: 5 } }];
  assert.deepEqual(plain(h.sources.mergeMoodLenses([rows], { sort: "votes" }).map((r) => r.key)), ["b", "c", "a"]);
});
