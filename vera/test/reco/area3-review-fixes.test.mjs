import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import vm from "node:vm";
import { createDiscovery } from "../../reco/discovery.js";
import { veraGenres } from "../../reco/genres.js";
import { createTestHost, isAdultMetaRow, viewerAgeCap, viewerIsRestricted } from "../../reco/host.js";
import { createMoodSources } from "../../reco/moods/sources.js";
import { veraVectors } from "../../reco/vector-search.js";
import { createWatch } from "../../reco/watch.js";
import { repoRoot } from "../repo.mjs";

const read = (rel) => readFileSync(join(repoRoot, rel), "utf8").replace(/\r\n/g, "\n");

function makeHost({ viewer = { id: "v1", stremioId: "s1" }, allowAdult = false, settings = {}, apiKeys = { tmdbKey: "k", tvdbKey: "tvk" }, fetchFn = null } = {}) {
  const host = createTestHost({
    storageData: { [`${viewer.id}:adultContent`]: allowAdult },
    settings: { tmdbKey: apiKeys.tmdbKey || "", tvdbKey: apiKeys.tvdbKey || "", veraVectorForYou: true, ...settings },
    apiKeys,
    viewer,
    fetch: fetchFn || (async () => ({ ok: false, status: 404, json: async () => ({}) })),
    keep: async (list) => list,
  });
  return { host };
}

describe("Area 3 review fixes", () => {
  test("Finding 2: collections preserve adult flags across builders and tvdbCollection drops adult titles when 18+ is off", async () => {
    const { host } = makeHost({ allowAdult: false });
    const tvdbResponses = {
      "search/remoteid/tt1000001": { status: "success", data: [{ movie: { id: 101 } }] },
      "movies/101/extended?short=true": { status: "success", data: { id: 101, name: "Clean Film", lists: [{ id: 500, name: "Mixed Franchise", isOfficial: true }] } },
      "lists/500/extended": { status: "success", data: { id: 500, name: "Mixed Franchise", isOfficial: true, entities: [{ movieId: 101 }, { movieId: 102 }, { movieId: 103 }, { movieId: 104 }] } },
      // (TheTVDB's own genres are { id, name, slug }; TMDB finds nothing for this one)
      "movies/104/extended?short=true": { status: "success", data: { id: 104, name: "Marked On TheTVDB", year: "2026", genres: [{ id: 40, name: "Adult", slug: "adult" }], remoteIds: [{ sourceName: "IMDB", id: "tt9999994" }] } },
      "movies/102/extended?short=true": { status: "success", data: { id: 102, name: "Adult Spinoff", year: "2024", remoteIds: [{ sourceName: "IMDB", id: "tt9999999" }] } },
      "movies/103/extended?short=true": { status: "success", data: { id: 103, name: "Clean Sequel", year: "2025", remoteIds: [{ sourceName: "IMDB", id: "tt1000003" }] } },
    };
    const search = {
      get: async () => null,
      imdb: async () => null,
      tmdbFind: async (id) => {
        if (id === "tt9999999") {
          return { movie_results: [{ id: 9999, title: "Adult Spinoff XXX", adult: true, release_date: "2024-05-01", poster_path: "/adult.jpg" }], tv_results: [] };
        }
        if (id === "tt1000003") {
          return { movie_results: [{ id: 1003, title: "Clean Sequel", adult: false, release_date: "2025-05-01", poster_path: "/seq.jpg" }], tv_results: [] };
        }
        return { movie_results: [], tv_results: [] };
      },
      allowAdult: () => false,
      viewerStillActive: () => () => true,
      libraryFlags: async () => new Map(),
    };
    const disc = createDiscovery({ host, search, watch: createWatch({ host }), genres: veraGenres, vectors: veraVectors, includeMoods: false });
    disc.tvdb.jwt = async () => ({ ok: true, token: "tok" });
    disc.tvdb.fetch = async (url) => {
      const p = String(url).replace("https://api4.thetvdb.com/v4/", "");
      return tvdbResponses[p] ? { ok: true, status: 200, json: async () => tvdbResponses[p] } : { ok: false, status: 404, json: async () => ({}) };
    };

    const offRes = await disc.moreLike.tvdbCollection(
      "movie",
      "tt1000001",
      { id: 1001, title: "Clean Film", release_date: "2022-01-01", poster_path: "/clean.jpg" },
      "2026-12-22",
      () => true,
      Date.now() + 5000,
      { includeAdult: false },
    );
    assert.deepEqual(offRes.collection.items.map((x) => x.id), ["tt1000001", "tt1000003"]);

    // buildCollection, mergeMovieCollections, and adoptAnchorTvdbCollection preserve adult: true across all markers
    const built = disc.moreLike.buildCollection("Test", "movie", "tt1000001", "2026-12-22", [
      { id: "tt1000001", type: "movie", name: "Clean", releaseDate: "2022-01-01" },
      { id: "tt9999991", type: "movie", name: "Flag1", releaseDate: "2023-01-01", adult: true },
      { id: "tt9999992", type: "movie", name: "Flag2", releaseDate: "2024-01-01", behaviorHints: { adult: true } },
      { id: "tt9999993", type: "movie", name: "Flag3", releaseDate: "2025-01-01", genres: ["Adult"] },
    ]);
    assert.equal(built.items.find((x) => x.id === "tt1000001").adult, undefined);
    for (const aid of ["tt9999991", "tt9999992", "tt9999993"]) {
      assert.equal(built.items.find((x) => x.id === aid).adult, true, `buildCollection must preserve adult on ${aid}`);
    }

    const merged = disc.moreLike.mergeMovieCollections(built, built, "movie", "tt1000001", "2026-12-22");
    assert.equal(merged.items.find((x) => x.id === "tt9999991").adult, true);

    const seriesCol = disc.moreLike.buildCollection("Series Col", "series", "tt2000001", "2026-12-22", [
      { id: "tt2000001", type: "series", name: "Anchor", releaseDate: "2020-01-01" },
      { id: "tt2000002", type: "series", name: "Adult OVA", releaseDate: "2021-01-01", isAdult: true },
    ]);
    const adopted = disc.moreLike.adoptAnchorTvdbCollection(
      seriesCol,
      "tt2000001",
      "Fallback",
      { id: "tt2000003", type: "series", name: "New", releaseDate: "2022-01-01" },
      [],
      "tt2000003",
      "2026-12-22",
    );
    assert.equal(adopted.items.find((x) => x.id === "tt2000002").adult, true);
  });

  test("Finding 3: billboard refuses |ad dxbi.forYou and filters adult stockCandidates & hydrated mem rows when 18+ is off", async () => {
    const { host } = makeHost({ allowAdult: false });
    host.local.setItem("dxbi.forYou", JSON.stringify({
      sig: "v1|tt100|ad",
      profile: "s1",
      t: Date.now(),
      vera: 12,
      list: [{ _id: "tt8880001", type: "movie", name: "Opted-In Adult Pick", poster: "https://img/a.jpg" }],
      fresh: [{ _id: "tt8880002", type: "movie", name: "Opted-In Adult Fresh", poster: "https://img/b.jpg" }],
    }));
    const search = { get: async () => ({ results: [] }), imdb: async () => null, allowAdult: () => false, TV_GENRE: {} };
    const disc = createDiscovery({ host, search, watch: createWatch({ host }), genres: veraGenres, vectors: veraVectors, includeMoods: false });

    const recent = await disc.billboard.recentBillboardCandidates({ source: "movie", viewerId: "v1", stremioId: "s1", taste: {} });
    assert.deepEqual(recent, [], "must refuse |ad dxbi.forYou when allowAdult is false");

    // Also test non-|ad dxbi.forYou containing an adult item (flagged via behaviorHints or genres)
    host.local.setItem("dxbi.forYou", JSON.stringify({
      sig: "v1|tt100",
      profile: "s1",
      t: Date.now(),
      vera: 12,
      list: [
        { _id: "tt8880003", type: "movie", name: "Tagged Adult", behaviorHints: { adult: true } },
        { _id: "tt8880004", type: "movie", name: "Clean Pick" },
      ],
      fresh: [],
    }));
    const recent2 = await disc.billboard.recentBillboardCandidates({ source: "movie", viewerId: "v1", stremioId: "s1", taste: {} });
    assert.deepEqual(recent2.map((c) => c.id), ["tt8880004"]);

    const curated = await disc.billboard.curateBillboardPool(
      [
        { id: "tt7770001", type: "movie", name: "Adult Stock 1", adult: true, description: "Desc", background: "https://img/bg1.jpg" },
        { id: "tt7770002", type: "movie", name: "Adult Stock 2", genres: ["Adult"], description: "Desc", background: "https://img/bg2.jpg" },
        { id: "tt7770003", type: "movie", name: "Clean Stock 1", genres: ["Drama"], description: "Clean 1", background: "https://img/bg3.jpg" },
        { id: "tt7770004", type: "movie", name: "Clean Stock 2", genres: ["Comedy"], description: "Clean 2", background: "https://img/bg4.jpg" },
        { id: "tt7770005", type: "movie", name: "Clean Stock 3", genres: ["Sci-Fi"], description: "Clean 3", background: "https://img/bg5.jpg" },
      ],
      { source: "movie", viewerId: "v1", stremioId: "s1", recentTask: Promise.resolve([]) },
    );
    assert.ok(curated && curated.length === 3);
    assert.equal(curated.some((c) => c.id === "tt7770001" || c.id === "tt7770002"), false);
  });

  test("Finding 4: forYou.recommended, savedRaw, and forYou() Layer 2/Tower D filter adult rows when 18+ is off", async () => {
    const src = read("vera/reco/for-you-row.js");
    const ls = new Map();
    const ctx = {
      isAdultMetaRow,
      viewerIsRestricted,
      apiKey: () => "tmdb-key",
      viewers: { current: () => ({ id: "v1", stremioId: "s1" }) },
      restrict: { kidsAge: () => 0 },
      localStorage: { getItem: (k) => ls.get(k) ?? null, setItem: (k, v) => ls.set(k, String(v)) },
      store: { get: () => null, set: () => {} },
      veraSearch: {
        allowAdult: () => false,
        get: async (path) => {
          if (path.startsWith("find/")) return { movie_results: [{ id: 10 }] };
          if (path === "movie/10/recommendations") {
            return {
              results: [
                { id: 201, title: "Adult Rec", adult: true, release_date: "2024-01-01", poster_path: "/a.jpg" },
                { id: 202, title: "Clean Rec", adult: false, release_date: "2024-02-01", poster_path: "/c.jpg" },
              ],
            };
          }
          if (path === "movie/201/external_ids") return { imdb_id: "tt2010001" };
          if (path === "movie/202/external_ids") return { imdb_id: "tt2020002" };
          return null;
        },
      },
      Promise, Date, Number, String, Array, Object, Math, JSON, Map, Set, RegExp, encodeURIComponent,
      accountSession: { onAccountSwitch() {} },
    };
    const fyRow = vm.runInNewContext(`${src}\nforYou;`, ctx);
    const recs = await fyRow.recommended({ _id: "tt0000010", type: "movie" });
    assert.deepEqual(recs.map((r) => r.id), ["tt2020002"]);

    // savedRaw refuses a |ad list when allowAdult is off
    ls.set("dxbi.forYou", JSON.stringify({
      sig: "v1|tt0000010|ad",
      profile: "s1",
      t: Date.now(),
      vera: fyRow.VERSION,
      source: "vera",
      list: [{ _id: "tt2010001", type: "movie", name: "Adult" }],
    }));
    assert.equal(fyRow.savedRaw("v1|tt0000010|ad"), null);

    // forYou() filters isAdult=true Layer 2 neighbors and Tower D vector items even if server returns them
    const { host } = makeHost({
      viewer: { id: "v1", stremioId: "s1" },
      allowAdult: false,
      fetchFn: async (url) => {
        if (String(url).includes("/v1/for-you/search")) {
          return { ok: true, status: 200, json: async () => ({ ok: true, items: [
            { id: "movie:555", tmdbId: 555, media: "movie", title: "Adult Vec", posterPath: "/v.jpg", releaseDate: "2020-01-01", voteAverage: 8.1, voteCount: 500, genres: [18], isAdult: true, imdbId: "tt0555555" },
            { id: "movie:557", tmdbId: 557, media: "movie", title: "Clean Vec", posterPath: "/v2.jpg", releaseDate: "2020-01-01", voteAverage: 8.1, voteCount: 500, genres: [18], isAdult: false, imdbId: "tt0557777" },
          ] }) };
        }
        if (String(url).includes("/v1/neighbors/")) {
          return { ok: true, status: 200, json: async () => ({ ok: true, neighbors: [
            { id: "movie:556", tmdbId: 556, media: "movie", title: "Adult Nb", posterPath: "/n.jpg", releaseDate: "2021-01-01", voteAverage: 8.2, voteCount: 600, genres: [18], isAdult: true, imdbId: "tt0556666" },
          ] }) };
        }
        return { ok: false, status: 404, json: async () => ({}) };
      },
    });
    const search = {
      get: async (path) => {
        if (path.startsWith("find/")) return { movie_results: [{ id: 100, genre_ids: [18], original_language: "en", release_date: "2020-01-01" }] };
        if (path.includes("/recommendations")) return { results: [{ id: 101, title: "Clean Rec", poster_path: "/r1.jpg", genre_ids: [18], release_date: "2021-01-01", adult: false, vote_average: 7.8, vote_count: 500, popularity: 50, original_language: "en" }] };
        if (path.includes("/external_ids")) return { imdb_id: "tt0101001" };
        return { results: [] };
      },
      imdb: async (m, id) => `tt000${id}`,
      allowAdult: () => false,
    };
    const disc = createDiscovery({ host, search, watch: createWatch({ host }), genres: veraGenres, vectors: veraVectors, includeMoods: false, catalogEndpoint: "https://catalog.test" });
    const lib = [{ _id: "tt0000100", type: "movie", name: "Seed", state: { lastWatched: new Date(Date.now() - 86400e3).toISOString(), timesWatched: 1, duration: 6000000, overallTimeWatched: 6000000 } }];
    const fy = await disc.recs.forYou(lib, [], 10, 5, [], () => true);
    const ids = (fy?.list || []).map((x) => x._id);
    assert.equal(ids.includes("tt0555555"), false, "adult Tower D item must be blocked");
    assert.equal(ids.includes("tt0556666"), false, "adult Layer 2 neighbor must be blocked");
    assert.equal(ids.includes("tt0557777"), true, "clean Tower D item stays");
  });

  test("Finding 5: maxAge-only restricted viewers (10 and 16) are gated identically to kids across For You, signals, snapshot, passive-signals, and profiles-bridge", async () => {
    for (const age of [10, 16]) {
      const seenCatalog = [];
      const { host } = makeHost({
        viewer: { id: `max${age}`, stremioId: "s1", maxAge: age },
        allowAdult: false,
        fetchFn: async (url) => { seenCatalog.push(String(url)); return { ok: false, status: 404, json: async () => ({}) }; },
      });
      host.local.setItem("dxbi.forYou", JSON.stringify({
        sig: `max${age}|tt100`,
        profile: "s1",
        t: Date.now(),
        vera: 12,
        list: [{ _id: "tt1234567", type: "movie", name: "X" }],
        fresh: [],
      }));
      const disc = createDiscovery({ host, search: { get: async () => ({ results: [] }), allowAdult: () => false }, watch: createWatch({ host }), genres: veraGenres, vectors: veraVectors, includeMoods: false, catalogEndpoint: "https://catalog.test" });
      assert.equal(disc.signals.noteForYouSignal(`max${age}`, { kind: "open", type: "movie", id: "tt0000100" }).ok, false);
      const lib = [{ _id: "tt0000100", type: "movie", name: "Seed", state: { lastWatched: new Date(Date.now() - 86400e3).toISOString(), timesWatched: 1, duration: 6000000, overallTimeWatched: 6000000 } }];
      assert.equal(await disc.recs.forYou(lib, [], 10, 5, [], () => true), null);
      assert.deepEqual(seenCatalog, []);
      assert.equal(disc.recs.cachedForYouIds(`max${age}`, "s1").all.size, 0);
      assert.equal(disc.recs.activeBillboardIds().size, 0);
    }

    // passive-signals treats maxAge-only as kids
    const passiveSrc = read("vera/reco/passive-signals.js");
    const passiveObj = vm.runInNewContext(`${passiveSrc}\nforYouSignals;`, {
      viewerIsRestricted,
      restrict: { kidsAge: () => 16 },
      viewers: { current: () => ({ id: "teen", stremioId: "s1", maxAge: 16 }) },
      accountSession: { onAccountSwitch() {} },
      Date, Number, Map, WeakSet, RegExp, String,
    });
    assert.equal(passiveObj.same({ id: "teen", stremioId: "s1", maxAge: 16 }, "teen", "s1"), false);

    // profiles-bridge.js veraNewForYou & veraProfiles respect maxAge-only viewers
    const pbSrc = read("vera/phone/profiles-bridge.js");
    const maxViewer = { id: "teen", name: "Teen", maxAge: 16, stremioId: null };
    const pbObj = vm.runInNewContext(`({ ${pbSrc}\n})`, {
      viewerIsRestricted,
      viewerAgeCap,
      settings: { forYou: true, whoIsWatching: false },
      viewers: { current: () => maxViewer, list: () => ({ list: [maxViewer], current: "teen" }), pinLocked: () => false, lockedNow: () => false, anyKids: () => true },
      restrict: { kidsAge: () => 16, unlocked: false },
      parentPin: { isSet: () => false },
      veraStremio: { readOnce: true, on: () => false, needsPin: () => false, avatars: () => [], max: 6 },
      stremioLibrary: () => [],
      forYou: { seed: () => { throw new Error("should not call seed for maxAge viewer"); } },
      veraColour: () => "#000",
      veraPicture: () => null,
      veraImage: () => null,
      veraAccentKey: () => "",
      ACCENTS: {},
      KID_LEVELS: [],
      VERA_COLOURS: [],
      VERA_PICTURES: [],
      Number, Date, Array, Object, String, RegExp, Promise,
    });
    assert.deepEqual(JSON.parse(JSON.stringify(pbObj.veraNewForYou())), { name: "New for you", items: [] });
    const prof = await pbObj.veraProfiles();
    assert.equal(prof.list[0].kids, 16);
    assert.equal(prof.instantHomeSafe, false);
  });

  test("Finding 6: allPage caps empty pages per call, advances so next page continues, and stops immediately on cancel()", async () => {
    const src = read("vera/search/index.js");
    const makeSearch = (getImpl) => {
      const ctx = {
        URL, URLSearchParams, Date, Math, JSON, Promise, Number, Set, Map, Array, Object, String, Error,
        setTimeout, clearTimeout,
        settings: { tmdbKey: "k" },
        apiKey: () => "k",
        viewers: { current: () => ({ id: "v1" }), key: (k) => `v1:${k}` },
        store: { get: () => null, set: () => {} },
        restrict: { kidsAge: () => 0 },
        veraSearchTmdb: {}, veraSearchLibrary: {}, veraSignals: {}, veraRecs: {},
        veraBillboardPool: {}, veraTaste: {}, veraMoreLike: {}, veraMood: {},
      };
      const vs = vm.runInNewContext(`${src}\nveraSearch;`, ctx);
      vs.get = getImpl;
      return vs;
    };

    // Pages 1..6 return English (rejected by languages:["other"]), page 7 returns Polish (accepted)
    let fetches = 0;
    const vs = makeSearch(async (path, params) => {
      fetches++;
      const isHit = params.page === 7;
      return {
        page: params.page,
        total_pages: 50,
        total_results: 1000,
        results: [{ id: fetches, title: isHit ? "Polish Film" : "English Film", original_language: isHit ? "pl" : "en", release_date: "2024-01-01", poster_path: "/p.jpg" }],
      };
    });
    const f = { type: "all", sort: "popular", languages: ["other"], genres: {}, decades: [], rating: 0, length: "any" };
    const sides = [{ ...f, type: "movie" }, { ...f, type: "series" }];

    const p1 = await vs.allPage(f, sides, 1, "v1");
    assert.equal(fetches, 12, "page 1 stops at ALL_PAGE_EMPTY_CAP (6) per side instead of spinning 50 pages");
    assert.equal(p1.rows.length, 0);
    assert.equal(p1.more, true, "page 1 still reports more:true so the grid can continue");

    const p2 = await vs.allPage(f, sides, 2, "v1");
    assert.ok(p2.rows.length > 0, "page 2 continues from TMDB page 7 and finds matching rows");
    assert.equal(p2.rows[0].t.original_language, "pl");

    // Cancellation stops allPage after the in-flight page without scanning further
    let cancelFetches = 0;
    let cancelled = false;
    const vs2 = makeSearch(async (path, params) => {
      cancelFetches++;
      if (cancelFetches >= 2) cancelled = true;
      return { page: params.page, total_pages: 50, total_results: 1000, results: [{ id: cancelFetches, title: "EN", original_language: "en", release_date: "2024-01-01", poster_path: "/p.jpg" }] };
    });
    await assert.rejects(
      () => vs2.allPage(f, sides, 1, "v1", () => { if (cancelled) throw new Error("Browse superseded"); }),
      /Browse superseded/,
    );
    assert.equal(cancelFetches, 2, "stops immediately once cancelled instead of continuing to empty cap");
  });

  test("Finding 7: resolveTmdbKeywords does not cache transient failures and expires old empty entries after 6h", async () => {
    const { host } = makeHost();
    let calls = 0;
    const search = {
      get: async () => {
        calls++;
        if (calls === 1) throw new Error("HTTP 429");
        return { results: [{ id: 9840, name: "time loop" }] };
      },
      TV_GENRE: {},
    };
    const sources = createMoodSources({ host, search, tags: { readTags: () => ({ items: {} }) }, genres: veraGenres });
    assert.deepEqual(await sources.resolveTmdbKeywords(["time loop"]), []);
    assert.deepEqual(await sources.resolveTmdbKeywords(["time loop"]), [9840]);
    assert.equal(calls, 2);

    // Pre-existing poisoned empty entry older than 6h is re-fetched instead of waiting 30 days
    host.local.setItem("vera.tmdbKwCacheExact", JSON.stringify({
      v: 1,
      items: {
        "time loop": { at: Date.now() - 7 * 3600e3, ids: [] },
        "valid term": { at: Date.now() - 7 * 3600e3, ids: [1234] },
      },
    }));
    const recovered = await sources.resolveTmdbKeywords(["time loop", "valid term"]);
    assert.deepEqual(recovered.sort((a, b) => a - b), [1234, 9840]);
    assert.equal(calls, 3, "only the expired empty term re-fetched; valid term stayed cached");
  });

  test("Finding 8: veraTags.mergeEntry and forYou() seed warm preserve creators, kwIds, netId, year, tmdb, and catalog", async () => {
    const { host } = makeHost({ settings: { veraOpenRouterKey: "sk-or-test" } });
    // Pre-populate a catalog entry so we also verify catalog fields aren't clobbered
    host.local.setItem("vera.forYouTags", JSON.stringify({
      v: 1,
      items: {
        "movie/100": { at: Date.now() - 40 * 86400e3, net: "A24", netId: 41077, year: "2020", tags: ["Mind-Bending"], kwIds: [9840], catalog: 1, full: false },
      },
    }));
    const search = {
      get: async (path) => {
        if (path.startsWith("find/")) return { movie_results: [{ id: 100, genre_ids: [18], original_language: "en", release_date: "2020-01-01" }] };
        if (path === "movie/100") {
          return {
            id: 100,
            release_date: "2020-01-01",
            production_companies: [{ id: 41077, name: "A24" }],
            keywords: { keywords: [{ id: 9840, name: "time loop" }, { id: 4565, name: "dystopia" }] },
            credits: { crew: [{ id: 525, name: "Christopher Nolan", job: "Director" }] },
          };
        }
        if (path.includes("/recommendations")) return { results: [{ id: 101, title: "Rec 1", poster_path: "/r1.jpg", genre_ids: [18], release_date: "2021-01-01", adult: false, vote_average: 7.8, vote_count: 500, popularity: 50, original_language: "en" }] };
        return { results: [] };
      },
      imdb: async (m, id) => `tt000${id}`,
      allowAdult: () => false,
    };
    const ai = {
      rerankEnabled: () => true,
      rerankForYou: async (list, fresh) => ({ list, fresh, applied: false, aiFailed: false }),
      DECISION_LIST_MAX: 300,
      DECISION_FRESH_MAX: 60,
    };
    const disc = createDiscovery({ host, search, ai, watch: createWatch({ host }), genres: veraGenres, vectors: veraVectors, includeMoods: false });
    const lib = [{ _id: "tt0000100", type: "movie", name: "Seed", state: { lastWatched: new Date(Date.now() - 86400e3).toISOString(), timesWatched: 1, duration: 6000000, overallTimeWatched: 6000000 } }];
    await disc.recs.forYou(lib, [], 10, 5, [], () => true);

    const entry = JSON.parse(host.local.getItem("vera.forYouTags")).items["movie/100"];
    assert.deepEqual(entry.creators, [[525, "Christopher Nolan"]]);
    assert.deepEqual(entry.kwIds, [9840, 4565]);
    assert.equal(entry.netId, 41077);
    assert.equal(entry.year, "2020");
    assert.equal(entry.tmdb, 1);
    assert.equal(entry.catalog, 1);
    assert.ok(entry.tags.includes("Mind-Bending") && entry.tags.includes("time loop"));
  });

  test("Finding 9: veraAbout uses shared veraDiscovery.tvdb when present and retries on 401 + clears token on account switch in fallback mode", async () => {
    const src = read("vera/phone/about.js");

    // 1. Shared veraDiscovery.tvdb path: 401 invalidates JWT and retries once so data loads immediately
    let sharedLogins = 0;
    let sharedReq = 0;
    const { host } = makeHost({
      apiKeys: { tvdbKey: "tvdb-k" },
      fetchFn: async (url, init) => {
        const u = String(url);
        if (u === "https://api4.thetvdb.com/v4/login") {
          sharedLogins++;
          return { ok: true, status: 200, json: async () => ({ data: { token: `shared-jwt-${sharedLogins}` } }) };
        }
        if (u.includes("search/remoteid/")) {
          sharedReq++;
          if (init?.headers?.Authorization === "Bearer shared-jwt-1") {
            return { ok: false, status: 401, json: async () => ({ status: "failure" }) };
          }
          return { ok: true, status: 200, json: async () => ({ data: [{ series: { id: 77 } }] }) };
        }
        if (u.includes("series/77/extended")) {
          return { ok: true, status: 200, json: async () => ({ data: { image: "https://artworks.thetvdb.com/hero.jpg", artworks: [] } }) };
        }
        return { ok: false, status: 404, json: async () => ({}) };
      },
    });
    const disc = createDiscovery({ host, search: {}, watch: createWatch({ host }), genres: veraGenres, vectors: veraVectors, includeMoods: false });
    const sharedAbout = vm.runInNewContext(`({ ${src}\n})`, {
      globalThis: {},
      Date, Math, JSON, Promise, Number, Set, Map, Array, Object, String, RegExp, encodeURIComponent, setTimeout, clearTimeout,
      AbortSignal: { timeout: () => undefined },
      apiKey: (k) => (k === "tvdbKey" ? "tvdb-k" : ""),
      readCached: () => undefined,
      writeCached: () => {},
      veraCatalog: undefined,
      veraDiscovery: disc,
      fetch: async (url) => {
        if (String(url).includes("v3-cinemeta.strem.io")) {
          return { ok: true, status: 200, json: async () => ({ meta: { name: "Show", genres: ["Drama"], cast: ["Actor"] } }) };
        }
        return { ok: false, status: 404, json: async () => ({}) };
      },
    });
    const out1 = await sharedAbout.veraAbout("series", "tt0000101");
    assert.equal(sharedLogins, 2, "shared tvdb client re-logged in after 401");
    assert.equal(out1.heroPoster, "https://artworks.thetvdb.com/hero.jpg");

    // 2. Fallback path (no veraDiscovery): clears __veraTvdbJwt on 401, re-logs in once, and clears on account switch
    let fbLogins = 0;
    const gBox = {};
    let switchCb = null;
    const fbAbout = vm.runInNewContext(`({ ${src}\n})`, {
      globalThis: gBox,
      Date, Math, JSON, Promise, Number, Set, Map, Array, Object, String, RegExp, encodeURIComponent, setTimeout, clearTimeout,
      AbortSignal: { timeout: () => undefined },
      apiKey: (k) => (k === "tvdbKey" ? "tvdb-k" : ""),
      readCached: () => undefined,
      writeCached: () => {},
      veraCatalog: undefined,
      accountSession: { onAccountSwitch: (_name, fn) => { switchCb = fn; } },
      fetch: async (url, init) => {
        const u = String(url);
        if (u.includes("v3-cinemeta.strem.io")) {
          return { ok: true, status: 200, json: async () => ({ meta: { name: "Show", genres: ["Drama"], cast: ["Actor"] } }) };
        }
        if (u === "https://api4.thetvdb.com/v4/login") {
          fbLogins++;
          return { ok: true, status: 200, json: async () => ({ data: { token: `fb-jwt-${fbLogins}` } }) };
        }
        if (u.includes("search/remoteid/")) {
          if (init?.headers?.Authorization === "Bearer fb-jwt-1") {
            return { ok: false, status: 401, json: async () => ({ status: "failure" }) };
          }
          return { ok: true, status: 200, json: async () => ({ data: [{ series: { id: 88 } }] }) };
        }
        if (u.includes("series/88/extended")) {
          return { ok: true, status: 200, json: async () => ({ data: { image: "https://artworks.thetvdb.com/fb.jpg", artworks: [] } }) };
        }
        return { ok: false, status: 404, json: async () => ({}) };
      },
    });
    const out2 = await fbAbout.veraAbout("series", "tt0000102");
    assert.equal(fbLogins, 2, "fallback re-logged in after 401");
    assert.equal(out2.heroPoster, "https://artworks.thetvdb.com/fb.jpg");
    assert.equal(gBox.__veraTvdbJwt.token, "fb-jwt-2");
    assert.equal(typeof switchCb, "function");
    switchCb();
    assert.equal(gBox.__veraTvdbJwt, null, "account switch clears cached fallback TVDB JWT");
  });

  test("a TheTVDB sign-in told to wait (429) keeps the details only briefly; a refused key keeps them", async () => {
    const src = read("vera/phone/about.js");
    const keptFor = async (answer) => {
      const written = [];
      const api = vm.runInNewContext(`({ ${src}\n})`, {
        globalThis: {},
        Date, Math, JSON, Promise, Number, Set, Map, Array, Object, String, RegExp, encodeURIComponent, setTimeout, clearTimeout,
        AbortSignal: { timeout: () => undefined },
        apiKey: (k) => (k === "tvdbKey" ? "tvdb-k" : ""),
        readCached: () => undefined,
        writeCached: (key) => written.push(key),
        veraCatalog: undefined,
        veraDiscovery: { tvdb: { jwt: async () => answer, getJson: async () => ({ ok: false, status: 404 }) } },
        fetch: async (url) => (String(url).includes("v3-cinemeta.strem.io")
          ? { ok: true, status: 200, json: async () => ({ meta: { name: "Show", genres: ["Drama"], cast: ["Actor"] } }) }
          : { ok: false, status: 404, json: async () => ({}) }),
      });
      assert.ok(await api.veraAbout("series", "tt0000103"));
      return written.length ? "days" : "minutes";
    };
    assert.equal(await keptFor({ rateLimited: true }), "minutes");
    assert.equal(await keptFor(null), "minutes");
    assert.equal(await keptFor({ refused: true }), "days");
  });

  test("Finding 10: saveForYouSignals caps ignoredRatings to SIGNAL_MAX per viewer and drops empty buckets", () => {
    const { host } = makeHost();
    const disc = createDiscovery({ host, search: {}, watch: createWatch({ host }), genres: veraGenres, vectors: veraVectors, includeMoods: false });
    for (let i = 1; i <= 450; i++) {
      disc.signals.noteForYouSignal("v1", { kind: "ratingIgnored", type: "movie", id: `tt${String(i).padStart(7, "0")}` });
    }
    const stored = JSON.parse(host.local.getItem("vera.forYouSignals"));
    const keys = Object.keys(stored.ignoredRatings["v1:s1"]);
    assert.equal(keys.length, disc.signals.SIGNAL_MAX);
    assert.equal(keys.includes("tt0000001"), false, "oldest ignoredRatings evicted");
    assert.equal(keys.includes("tt0000450"), true, "newest ignoredRatings kept");
  });
});
