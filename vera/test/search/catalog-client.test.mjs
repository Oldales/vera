import test from "node:test";
import assert from "node:assert/strict";
import { createCatalog } from "../../reco/catalog.js";
import { createMoods } from "../../reco/moods.js";
import { createMoreLike } from "../../reco/more-like.js";
import { createTags } from "../../reco/tags.js";
import { veraGenres } from "../../reco/genres.js";

test("veraCatalog stays cleanly disabled when no endpoint is configured (safe for sliced VM tests)", () => {
  const cat = createCatalog({ search: {}, genres: veraGenres });
  assert.equal(cat.enabled(), false);
});

test("veraCatalog.browsePage translates Highest Rated, Anime->tv, maxAge, page-50 cap, seedImdb, and abort-safe cooldown", async () => {
  const seenUrls = [];
  const seeded = [];
  const search = { seedImdb: (m, id, tt) => seeded.push([m, id, tt]) };
  let mode = "ok";

  const cat = createCatalog({
    search,
    genres: veraGenres,
    endpoint: "https://vera-catalog.vera-sync.workers.dev",
    fetch: async (url) => {
      seenUrls.push(new URL(url));
      if (mode === "abort") {
        const e = new Error("The operation was aborted");
        e.name = "AbortError";
        throw e;
      }
      if (mode === "503") return { ok: false, status: 503, async json() { return { error: "down" }; } };
      return {
        ok: true,
        status: 200,
        async json() {
          return {
            more: true,
            items: [
              {
                media: "tv",
                tmdbId: 1396,
                imdbId: "tt0903747",
                title: "Breaking Bad",
                year: 2008,
                releaseDate: "2008-01-20",
                posterPath: "/bb.jpg",
                lang: "en",
                genreIds: [18, 80],
                kwIds: [10714],
                subgenres: ["slow-burn"],
                tags: ["crime", "chemistry"],
                score: 975,
                pop: 960,
                gemScore: 0,
                scores: { imdb: { r: 9.5, v: 2200000 }, tmdb: { r: 8.9, v: 14000 } },
                net: "AMC",
                netId: 174,
                creators: ["Vince Gilligan"],
              },
            ],
          };
        },
      };
    },
  });

  const res = await cat.browsePage(
    { type: "all", sort: "rated", genres: { 18: 1 }, decades: [2000], languages: ["en"] },
    1,
    { kidsAge: 13, isKids: true }
  );

  assert.ok(res && res.fromCatalog);
  assert.equal(res.more, true);
  assert.equal(res.rows.length, 1);
  assert.equal(res.rows[0].t._imdbId, "tt0903747");
  assert.equal(res.rows[0].t.vote_average, 9.75);
  assert.equal(res.rows[0].t.vote_count, 14000, "vote_count must stay on TMDB native scale");
  assert.deepEqual(seeded, [], "browsePage carries _imdbId on rows directly without flooding searchImdb");
  assert.equal(seenUrls[0].searchParams.get("sort"), "score");
  assert.equal(seenUrls[0].searchParams.get("maxAge"), "13");
  assert.equal(seenUrls[0].searchParams.get("hasImdb"), "1");

  // Anime tab maps to media=tv&isAnime=1 (matching TMDB Anime tab)
  await cat.browsePage({ type: "anime", sort: "rated" }, 1);
  assert.equal(seenUrls[1].searchParams.get("media"), "tv");
  assert.equal(seenUrls[1].searchParams.get("isAnime"), "1");

  // Page 50 clamps more=false; page 51 stops immediately with zero fetch
  const pg50 = await cat.browsePage({ type: "movie", sort: "rated" }, 50);
  assert.equal(pg50.more, false, "page 50 must clamp more=false");
  const countBefore51 = seenUrls.length;
  const pg51 = await cat.browsePage({ type: "movie", sort: "rated" }, 51);
  assert.deepEqual(pg51.rows, []);
  assert.equal(pg51.more, false);
  assert.equal(seenUrls.length, countBefore51, "page > 50 must not hit network");

  // Page 2 empty items returns clean end-of-list ({ rows: [], more: false }), NOT null
  const emptyCat = createCatalog({
    search,
    genres: veraGenres,
    endpoint: "https://vera-catalog.vera-sync.workers.dev",
    fetch: async () => ({ ok: true, status: 200, async json() { return { more: false, items: [] }; } }),
  });
  assert.equal(await emptyCat.browsePage({ type: "movie", sort: "rated" }, 1), null, "empty page 1 falls back to TMDB");
  assert.deepEqual(
    await emptyCat.browsePage({ type: "movie", sort: "rated" }, 2),
    { rows: [], more: false, total: null, fromCatalog: true },
    "empty page > 1 is clean end-of-list, distinct from null error"
  );

  // Client-side AbortError must NOT trip global 60 s cooldown
  mode = "abort";
  assert.equal(await cat.browsePage({ type: "movie", sort: "rated" }, 1), null);
  assert.equal(cat.enabled(), true, "AbortError must not trip global cooldown");

  // Transient 503 trips 60 s cooldown and fails open to null
  mode = "503";
  assert.equal(await cat.browsePage({ type: "movie", sort: "rated" }, 1), null);
  assert.equal(cat.enabled(), false, "503 must trip soft cooldown");
  cat.resetCooldown();
  assert.equal(cat.enabled(), true);
});

test("veraCatalog.fetchMoodCandidates honors companies[], scopes isAnime strictly, enforces lens excludes & candidateEligible", async () => {
  const seenUrls = [];
  const cat = createCatalog({
    search: { seedImdb: () => {} },
    genres: veraGenres,
    endpoint: "https://vera-catalog.vera-sync.workers.dev",
    fetch: async (url) => {
      seenUrls.push(new URL(url));
      return {
        ok: true,
        status: 200,
        async json() {
          return {
            items: [
              { media: "movie", tmdbId: 101, imdbId: "tt0000101", title: "Allowed Gem", genreIds: [35, 18], score: 850, gemScore: 810, scores: { imdb: { r: 8.4, v: 15000 }, tmdb: { r: 8.1, v: 400 } } },
              { media: "movie", tmdbId: 102, imdbId: "tt0000102", title: "Crime Film", genreIds: [35, 80], score: 860, gemScore: 820, scores: { imdb: { r: 8.5, v: 12000 }, tmdb: { r: 8.2, v: 350 } } },
              { media: "movie", tmdbId: 103, imdbId: "tt0000103", title: "Blocked Horror", genreIds: [27], score: 860, gemScore: 820, scores: { imdb: { r: 8.5, v: 12000 }, tmdb: { r: 8.2, v: 350 } } },
            ],
          };
        },
      };
    },
  });

  // 1. Mood with explicit lenses excluding Crime (80) on films + candidateEligible blocking Horror (27)
  const lensRows = await cat.fetchMoodCandidates(
    {
      id: "feel-good",
      maxVotes: 1500,
      minAgeDays: 365,
      lenses: [{ media: "movie", anyGenres: [35], excludeGenres: [80] }],
    },
    { type: "all", sort: "popular" },
    { kids: true },
    { sources: { candidateEligible: (row) => !row.t.genre_ids.includes(27) && row.t.vote_count <= 1500 } }
  );
  assert.equal(seenUrls[0].searchParams.get("sort"), "gem");
  assert.equal(seenUrls[0].searchParams.get("kidsSafe"), "1");
  assert.deepEqual(lensRows.map((r) => r.key), ["movie:101"], "must drop lens-excluded Crime (80) and Horror (27), while keeping TMDB-scale gem (400 <= 1500)");

  // 2. Single-company custom mood via companies[] sends company=41077 & media=all (preserving TV); multi-company bails out
  await cat.fetchMoodCandidates(
    { id: "a24", custom: true, companies: [41077] },
    { type: "all", sort: "popular" },
    { kids: false }
  );
  assert.equal(seenUrls[1].searchParams.get("company"), "41077");
  assert.equal(seenUrls[1].searchParams.get("media"), "all");

  assert.equal(
    cat.moodQueryParams({ id: "multi", custom: true, companies: [41077, 2] }, { type: "all" }, { kids: false }),
    null,
    "multi-company mood must bail out to TMDB lenses instead of dropping company scope"
  );

  // 3. Mixed custom mood with iyashikei does NOT force isAnime=1; built-in anime-vibes DOES set isAnime=1 without subgenre lock
  await cat.fetchMoodCandidates(
    { id: "custom-cozy", custom: true, subgenres: ["cozy", "iyashikei"] },
    { type: "all", sort: "popular" },
    { kids: false }
  );
  assert.equal(seenUrls[2].searchParams.get("subgenres"), "cozy,iyashikei");
  assert.equal(seenUrls[2].searchParams.get("isAnime"), null, "mixed custom mood must not force isAnime=1");

  await cat.fetchMoodCandidates(
    { id: "anime-vibes", subgenres: ["isekai", "iyashikei", "slice-of-life", "mecha"] },
    { type: "all", sort: "popular" },
    { kids: false }
  );
  assert.equal(seenUrls[3].searchParams.get("isAnime"), "1");
  assert.equal(seenUrls[3].searchParams.get("subgenres"), null);
});

test("veraCatalog.enrichBatch resolves multiple titles in 1 /v1/titles request without fake creator IDs", async () => {
  let reqCount = 0;
  const seeded = [];
  const cat = createCatalog({
    search: { seedImdb: (m, id, tt) => seeded.push([m, id, tt]) },
    genres: veraGenres,
    endpoint: "https://vera-catalog.vera-sync.workers.dev",
    fetch: async (url) => {
      reqCount++;
      const u = new URL(url);
      assert.equal(u.pathname, "/v1/titles");
      assert.equal(u.searchParams.get("ids"), "movie:550,tv:1396");
      return {
        ok: true,
        status: 200,
        async json() {
          return {
            items: {
              "movie:550": { media: "movie", tmdbId: 550, imdbId: "tt0137523", year: 1999, subgenres: ["psychological"], tags: ["twist"], kwIds: [12565], net: "20th Century Fox", creators: ["David Fincher"] },
            },
          };
        },
      };
    },
  });

  const out = await cat.enrichBatch([
    { type: "movie", tmdbId: 550 },
    { type: "tv", tmdbId: 1396 },
  ]);
  assert.equal(reqCount, 1);
  assert.equal(out.size, 1);
  const entry = out.get("movie/550");
  assert.ok(entry.tags.includes("psychological"));
  assert.equal(entry.creators, undefined, "must never emit fake negative creator IDs");
  assert.deepEqual(seeded, [["movie", 550, "tt0137523"]]);
});

test("veraCatalog enforces real BUILTIN_MOODS object-form lens genres, keepKeywords, Hidden gems Home sort=gem, and custom mood genres", () => {
  const moods = createMoods({ genres: veraGenres }).BUILTIN_MOODS;
  const byId = (id) => moods.find((m) => m.id === id);
  const cat = createCatalog({ search: {}, genres: veraGenres, endpoint: "https://vera-catalog.vera-sync.workers.dev", fetch: async () => null });

  // 1. Date night: sends romance/comedy/drama anyGenres + romance keywords; rejects Action/Thriller [28, 53] and non-romance TV Drama [18]
  const dn = byId("date-night");
  const dnParams = cat.moodQueryParams(dn, { type: "all", sort: "popular" }, { kids: false });
  assert.ok(dnParams.anyGenres && dnParams.anyGenres.includes("10749"), "Date night must scope genres in SQL");
  assert.ok(dnParams.keywords && dnParams.keywords.length > 0, "Date night (all) must scope romance keywords");
  const actionMovie = cat.toTmdbRow({ media: "movie", tmdbId: 1, title: "Action", genreIds: [28, 53], score: 750 });
  const romcomMovie = cat.toTmdbRow({ media: "movie", tmdbId: 2, title: "RomCom", genreIds: [10749, 35], score: 720 });
  const plainDramaTv = cat.toTmdbRow({ media: "tv", tmdbId: 3, title: "Plain Drama", genreIds: [18], score: 800, kwIds: [] });
  const romDramaTv = cat.toTmdbRow({ media: "tv", tmdbId: 4, title: "Rom Drama", genreIds: [18], score: 800, kwIds: [9840] });
  assert.equal(cat._passesMoodLensRules(actionMovie, dn), false, "Date night must reject Action/Thriller movie");
  assert.equal(cat._passesMoodLensRules(romcomMovie, dn), true, "Date night must accept RomCom movie");
  assert.equal(cat._passesMoodLensRules(plainDramaTv, dn), false, "Date night must reject non-romance Drama TV (keepKeywords)");
  assert.equal(cat._passesMoodLensRules(romDramaTv, dn), true, "Date night must accept romance-keyword Drama TV");

  // 2. Feel-good: rejects coming-of-age Crime movie [18, 80] (blocked by fg-film-warm exclude 80 AND fg-film-fam object genres {35:1,10751:1})
  const fg = byId("feel-good");
  const crimeComingOfAge = cat.toTmdbRow({ media: "movie", tmdbId: 5, title: "Crime COA", genreIds: [18, 80], score: 780, subgenres: ["coming-of-age"] });
  const familyComedy = cat.toTmdbRow({ media: "movie", tmdbId: 6, title: "Fam Com", genreIds: [35, 10751], score: 720 });
  assert.equal(cat._passesMoodLensRules(crimeComingOfAge, fg), false, "Feel-good must reject Crime film via object-form fg-film-fam genres");
  assert.equal(cat._passesMoodLensRules(familyComedy, fg), true, "Feel-good must accept Family Comedy film");

  // 3. Hidden gems on Home (eff.sort='popular', no eff.maxVotes) AND Browse (eff.sort='rated') both use sort=gem
  const hg = byId("hidden-gems");
  assert.equal(cat.moodQueryParams(hg, { type: "all", sort: "popular" }, { kids: false }).sort, "gem");
  assert.equal(cat.moodQueryParams(hg, { type: "all", sort: "rated" }, { kids: false }).sort, "gem");
  assert.equal(cat.moodQueryParams(hg, { type: "all", sort: "newest" }, { kids: false }).sort, "newest");

  // 4. Scary: rejects plain TV drama without horror keywords/subgenres; accepts supernatural TV
  const sc = byId("scary");
  const plainTv = cat.toTmdbRow({ media: "tv", tmdbId: 7, title: "Drama", genreIds: [18], score: 750, kwIds: [], subgenres: [] });
  const spookyTv = cat.toTmdbRow({ media: "tv", tmdbId: 8, title: "Spooky", genreIds: [10765, 18], score: 800, kwIds: [], subgenres: ["supernatural"] });
  assert.equal(cat._passesMoodLensRules(plainTv, sc), false);
  assert.equal(cat._passesMoodLensRules(spookyTv, sc), true);

  // 5. Custom mood without lenses respects mood.genres object { 878: 1, 27: -1 }
  const customParams = cat.moodQueryParams(
    { id: "c1", custom: true, genres: { 878: 1, 27: -1 } },
    { type: "all", sort: "popular" },
    { kids: false }
  );
  assert.equal(customParams.genres, "878");
  assert.equal(customParams.excludeGenres, "27");

  // 6. Quick watch (type="all", length="short"): caps SQL at runtimeMax=89 and enforces <=89 movie / <=35 TV (fail-closed on missing runtime)
  const qw = byId("quick-watch");
  const qwParams = cat.moodQueryParams(qw, { type: "all", sort: "popular" }, { kids: false });
  assert.equal(qwParams.runtimeMax, "89", "Quick watch all must cap SQL runtime at 89 min");
  const longMovie = cat.toTmdbRow({ media: "movie", tmdbId: 9, title: "Long Film", genreIds: [35], score: 750, runtime: 135 });
  const shortMovie = cat.toTmdbRow({ media: "movie", tmdbId: 10, title: "Short Film", genreIds: [35], score: 750, runtime: 84 });
  const noRuntimeMovie = cat.toTmdbRow({ media: "movie", tmdbId: 11, title: "No Runtime", genreIds: [35], score: 750, runtime: 0 });
  const longTv = cat.toTmdbRow({ media: "tv", tmdbId: 12, title: "Hour TV", genreIds: [35], score: 750, runtime: 58 });
  const shortTv = cat.toTmdbRow({ media: "tv", tmdbId: 13, title: "Sitcom", genreIds: [35], score: 750, runtime: 24 });
  assert.equal(cat._passesMoodLensRules(longMovie, qw), false, "Quick watch must reject 135-min feature film");
  assert.equal(cat._passesMoodLensRules(shortMovie, qw), true, "Quick watch must accept 84-min film");
  assert.equal(cat._passesMoodLensRules(noRuntimeMovie, qw), false, "Quick watch must fail closed on missing runtime");
  assert.equal(cat._passesMoodLensRules(longTv, qw), false, "Quick watch must reject 58-min TV episode");
  assert.equal(cat._passesMoodLensRules(shortTv, qw), true, "Quick watch must accept 24-min sitcom");
});

test("veraTags.warm keeps zero-AI-key (full=false) jobs queued for real TMDB creators after catalog batch and does not re-hit catalog", async () => {
  let catCalls = 0;
  let tmdbCalls = 0;
  const mem = new Map();
  const prevLs = globalThis.localStorage;
  globalThis.localStorage = {
    getItem: (k) => (mem.has(k) ? mem.get(k) : null),
    setItem: (k, v) => mem.set(k, String(v)),
    removeItem: (k) => mem.delete(k),
  };
  try {
    const cat = createCatalog({
      search: { seedImdb: () => {} },
      genres: veraGenres,
      endpoint: "https://vera-catalog.vera-sync.workers.dev",
      fetch: async () => {
        catCalls++;
        return {
          ok: true,
          status: 200,
          async json() {
            return {
              items: {
                "movie:27205": {
                  media: "movie",
                  tmdbId: 27205,
                  imdbId: "tt1375666",
                  year: 2010,
                  subgenres: ["psychological", "heist"],
                  tags: ["dream"],
                  kwIds: [12565],
                  net: "Warner Bros.",
                  creators: ["Christopher Nolan"],
                },
              },
            };
          },
        };
      },
    });
    const tags = createTags({
      search: {},
      catalog: cat,
    });
    const fakeTmdbGet = async () => {
      tmdbCalls++;
      return {
        release_date: "2010-07-16",
        keywords: { keywords: [{ id: 12565, name: "psychological thriller" }] },
        credits: { crew: [{ id: 525, name: "Christopher Nolan", job: "Director" }] },
      };
    };

    // Run warm() for a zero-AI-key job (full: false)
    tags.warm([{ key: "movie/27205", type: "movie", tmdbId: 27205, full: false }], fakeTmdbGet);
    for (let i = 0; i < 40 && tags.warming; i++) await new Promise((r) => setTimeout(r, 15));

    const saved = tags.readTags().items["movie/27205"];
    assert.ok(saved, "entry must be saved");
    assert.equal(saved.catalog, 1, "catalog flag must be preserved");
    assert.equal(saved.tmdb, 1, "tmdb flag must be set after credits fetch");
    assert.ok(saved.tags.includes("psychological"), "catalog subgenres must be retained");
    assert.deepEqual(saved.creators, [[525, "Christopher Nolan"]], "real TMDB creator IDs must be preserved for zero-AI-key users");
    assert.equal(catCalls, 1);
    assert.equal(tmdbCalls, 1);

    // Second warm() must skip both catalog and TMDB completely
    tags.warm([{ key: "movie/27205", type: "movie", tmdbId: 27205, full: false }], fakeTmdbGet);
    for (let i = 0; i < 20 && tags.warming; i++) await new Promise((r) => setTimeout(r, 15));
    assert.equal(catCalls, 1, "must not repeat /v1/titles on subsequent warm()");
    assert.equal(tmdbCalls, 1, "must not repeat TMDB credits on subsequent warm()");
  } finally {
    if (prevLs === undefined) delete globalThis.localStorage;
    else globalThis.localStorage = prevLs;
  }
});

test("Layer 2: veraCatalog fetchNeighbors/fetchTitleIntel/fetchFranchise, awards/sourceMaterial params, and moreLike blending", async () => {
  const seenUrls = [];
  const cat = createCatalog({
    search: {},
    genres: veraGenres,
    endpoint: "https://vera-catalog.vera-sync.workers.dev",
    fetch: async (url) => {
      const u = new URL(url);
      seenUrls.push(u);
      if (u.pathname === "/v1/neighbors/movie:27205") {
        return {
          ok: true,
          status: 200,
          async json() {
            return {
              neighbors: [
                {
                  media: "movie", tmdbId: 1124, imdbId: "tt0482571", title: "The Prestige", year: 2006,
                  releaseDate: "2006-10-20", posterPath: "/prestige.jpg", lang: "en", genreIds: [18, 9648, 878],
                  score: 880, pop: 800, scores: { imdb: { r: 8.5, v: 1400000 }, tmdb: { r: 8.2, v: 15500 } },
                  sim: 780, why: ["Director: Christopher Nolan", "Psychological"],
                },
                {
                  media: "tv", tmdbId: 9999, imdbId: "tt9999999", title: "Cross-Media Show", year: 2020,
                  releaseDate: "2020-05-01", posterPath: "/tv.jpg", lang: "en", genreIds: [18],
                  score: 820, pop: 500, scores: { tmdb: { r: 8.0, v: 900 } }, sim: 600, why: ["Psychological"],
                },
              ],
            };
          },
        };
      }
      if (u.pathname === "/v1/title/tv:1396") {
        return {
          ok: true,
          status: 200,
          async json() {
            return { title: { catalogId: "tv:1396", awards: ["emmy_winner"], episodeCurve: { seasons: [{ s: 1, avg: 870 }] } } };
          },
        };
      }
      if (decodeURIComponent(u.pathname) === "/v1/franchise/tmdb_col:119") {
        return {
          ok: true,
          status: 200,
          async json() {
            return { name: "LOTR", items: [{ catalogId: "movie:120" }] };
          },
        };
      }
      return { ok: false, status: 404, async json() { return {}; } };
    },
  });

  // 1. Awards & sourceMaterial query params + ep_avg sort
  const bp = cat.browseQueryParams({ type: "series", sort: "ep_avg", awards: ["emmy_winner"], sourceMaterial: ["book", "manga"] }, 1);
  assert.equal(bp.sort, "ep_avg");
  assert.equal(bp.awards, "emmy_winner");
  assert.equal(bp.sourceMaterial, "book,manga");

  // 2. fetchNeighbors with sameMedia & maxAge
  const nbs = await cat.fetchNeighbors("movie", 27205, { sameMedia: true, kidsAge: 13 });
  assert.equal(nbs.length, 1, "sameMedia must keep only movie neighbors");
  assert.equal(nbs[0].id, 1124);
  assert.equal(nbs[0]._imdbId, "tt0482571");
  assert.equal(seenUrls[0].searchParams.get("media"), "movie");
  assert.equal(seenUrls[0].searchParams.get("maxAge"), "13");

  // 2b. During the cooldown after a 5xx the call is skipped but still reports a failure (callers stay incomplete).
  const cooling = createCatalog({
    search: {}, genres: veraGenres, endpoint: "https://vera-catalog.vera-sync.workers.dev",
    fetch: async () => ({ ok: false, status: 503, async json() { return {}; } }),
  });
  let fails = 0;
  assert.deepEqual(await cooling.fetchNeighbors("movie", 1, { onFailure: () => fails++ }), []);
  assert.equal(cooling.enabled(), false);
  assert.deepEqual(await cooling.fetchNeighbors("movie", 1, { onFailure: () => fails++ }), []);
  assert.equal(fails, 2, "cooldown skip must report onFailure");
  const noEndpoint = createCatalog({ search: {}, genres: veraGenres, endpoint: "", fetch: async () => null });
  assert.deepEqual(await noEndpoint.fetchNeighbors("movie", 1, { onFailure: () => fails++ }), []);
  assert.equal(fails, 2, "no endpoint configured is not a failure");

  // 3. fetchTitleIntel & fetchFranchise
  const intel = await cat.fetchTitleIntel("tv", 1396, { episodes: true });
  assert.deepEqual(intel.awards, ["emmy_winner"]);
  assert.equal(intel.episodeCurve.seasons.length, 1);
  const fr = await cat.fetchFranchise("tmdb_col:119", { isKids: true });
  assert.equal(fr.name, "LOTR");
  assert.equal(seenUrls[2].searchParams.get("kidsSafe"), "1");

  // 4. moreLike blends catalog neighbor cleanly without needing TMDB imdb() lookup for _imdbId
  let imdbLookupCalls = 0;
  const more = createMoreLike({
    catalog: cat,
    search: {
      get: async (path) => {
        if (path === "movie/27205") {
          return {
            id: 27205, title: "Inception", release_date: "2010-07-16",
            genres: [{ id: 878, name: "Sci-Fi" }, { id: 9648, name: "Mystery" }],
            keywords: { keywords: [] },
            credits: { crew: [], cast: [] },
            recommendations: { results: [] },
            similar: { results: [] },
          };
        }
        return { results: [] };
      },
      imdb: async () => { imdbLookupCalls++; return "tt0000000"; },
    },
    recs: { viewerTaste: () => ({}) },
    tags: { warm: () => {} },
    ai: { enabled: () => false },
    taste: {},
    signals: {},
  });

  const res = await more.moreLike("movie", "movie", 27205);
  assert.equal(res.complete, true);
  assert.equal(res.list.length, 1);
  assert.equal(res.list[0].id, "tt0482571");
  assert.equal(res.list[0].name, "The Prestige");
  assert.ok(res.list[0].reason && res.list[0].reason.startsWith("Director: Christopher Nolan"));
  assert.equal(imdbLookupCalls, 0, "must use _imdbId from catalog neighbor directly without extra TMDB lookup");

  // 5. Transient 503 on catalog neighbors marks moreLike complete=false (never poisons moreCache); 404 keeps complete=true
  let failMode = "503";
  const flakyCat = createCatalog({
    search: {},
    genres: veraGenres,
    endpoint: "https://vera-catalog.vera-sync.workers.dev",
    fetch: async () => ({ ok: false, status: failMode === "503" ? 503 : 404, async json() { return {}; } }),
  });
  const flakyMore = createMoreLike({
    catalog: flakyCat,
    search: {
      get: async (path) => (path === "movie/27205"
        ? { id: 27205, title: "Inception", release_date: "2010-07-16", genres: [{ id: 878 }], keywords: { keywords: [] }, credits: { crew: [], cast: [] }, recommendations: { results: [] }, similar: { results: [] } }
        : { results: [] }),
      imdb: async () => null,
    },
    recs: { viewerTaste: () => ({}) },
    tags: { warm: () => {} },
    ai: { enabled: () => false },
    taste: {},
    signals: {},
  });
  const r503 = await flakyMore.moreLike("movie", "movie", 27205);
  assert.equal(r503.complete, false, "503 catalog error must mark moreLike incomplete");
  // Still cooling down: the skipped catalog call must keep the TMDB-only list incomplete (not cached as whole).
  assert.equal(flakyCat.enabled(), false);
  const rCooling = await flakyMore.moreLike("movie", "movie", 27205);
  assert.equal(rCooling.complete, false, "a cooldown-skipped catalog call must mark moreLike incomplete");
  flakyCat.resetCooldown();
  failMode = "404";
  const r404 = await flakyMore.moreLike("movie", "movie", 27205);
  assert.equal(r404.complete, true, "404 unindexed title must keep moreLike complete");
});

test("REV 174: browseQueryParams keeps Hidden gems under any sort and hides Talk/News/Soap on series like TMDB browsing", () => {
  const search = { tvNoiseHidden: (f) => (f.network ? [] : ["10767", "10763", "10766"]) };
  const cat = createCatalog({ search, genres: veraGenres, endpoint: "https://cat.test", fetch: async () => { throw new Error("no fetch"); } });
  const q = (f) => cat.browseQueryParams(f, 1, { nowMs: Date.parse("2026-12-12T00:00:00Z") });
  assert.equal(q({ type: "movie", gems: true, sort: "popular" }).sort, "gem");
  assert.equal(q({ type: "movie", gems: true, sort: "popular" }).gems, undefined);
  for (const sort of ["newest", "az", "rated"]) {
    const p = q({ type: "movie", gems: true, sort });
    assert.equal(p.gems, "1", sort);
    assert.notEqual(p.sort, "gem", sort);
  }
  assert.equal(q({ type: "movie", sort: "rated" }).gems, undefined);
  assert.equal(q({ type: "movie", sort: "rated" }).excludeGenres, undefined, "films never");
  assert.equal(q({ type: "movie", sort: "rated" }).excludeTvGenres, undefined, "films never");
  // (a series-only filter: All keeps its films; the viewer's own exclusions stay generic)
  assert.equal(q({ type: "series", sort: "rated" }).excludeGenres, undefined);
  assert.equal(q({ type: "series", sort: "rated" }).excludeTvGenres, "10767,10763,10766");
  assert.equal(q({ type: "all", sort: "rated" }).excludeTvGenres, "10767,10763,10766");
  assert.equal(q({ type: "all", sort: "rated" }).excludeGenres, undefined);
  assert.equal(q({ type: "series", sort: "rated", genres: { 27: -1 } }).excludeGenres, "27");
  assert.equal(q({ type: "series", sort: "rated", network: 49 }).excludeTvGenres, undefined);
  // Hidden gems keep their age floor even with Include unreleased on
  assert.equal(q({ type: "movie", gems: true, minAgeDays: 365, unreleased: true }).releasedBefore, "2025-12-12");
  assert.equal(q({ type: "movie", gems: true, minAgeDays: 365 }).releasedBefore, "2025-12-12");
  assert.equal(q({ type: "movie", sort: "rated", unreleased: true }).releasedBefore, undefined);
});

test("REV 174 review: an empty gem answer is zero gems, while an empty Highest Rated page 1 still falls back", async () => {
  const cat = createCatalog({ search: {}, genres: veraGenres, endpoint: "https://cat.test",
    fetch: async () => ({ ok: true, status: 200, json: async () => ({ items: [], more: false }) }) });
  const gems = await cat.browsePage({ type: "movie", gems: true, sort: "popular" }, 1);
  assert.deepEqual(gems && { rows: gems.rows, more: gems.more, total: gems.total }, { rows: [], more: false, total: 0 });
  assert.equal(await cat.browsePage({ type: "movie", sort: "rated" }, 1), null);
});

test("REV 174 review 2: gems=1 needs a Worker that says it applied it; a page of rows with no TMDB id is a fault, not the end", async () => {
  let body = { items: [], more: false };
  const cat = createCatalog({ search: {}, genres: veraGenres, endpoint: "https://cat.test",
    fetch: async () => ({ ok: true, status: 200, json: async () => body }) });
  const row = { media: "movie", tmdbId: 5, imdbId: "tt0000005", title: "G", releaseDate: "2015-01-01", posterPath: "/p.jpg", genreIds: [18], score: 800, scores: {} };
  body = { items: [row], more: true };
  assert.equal(await cat.browsePage({ type: "movie", gems: true, sort: "newest" }, 1), null, "older Worker, page 1: falls back");
  assert.equal(await cat.browsePage({ type: "movie", gems: true, sort: "newest" }, 2), null, "older Worker, page 2: Retry");
  body = { items: [row], more: true, gems: true };
  assert.equal((await cat.browsePage({ type: "movie", gems: true, sort: "newest" }, 1)).rows.length, 1);
  body = { items: [row], more: true };
  assert.equal((await cat.browsePage({ type: "movie", gems: true, sort: "popular" }, 1)).rows.length, 1, "sort=gem needs no echo");
  const bad = { ...row, tmdbId: null };
  body = { items: [bad], more: true, gems: true };
  assert.equal(await cat.browsePage({ type: "movie", sort: "rated" }, 2), null, "rows the app can't show with more to come: Retry");
  body = { items: [bad], more: false, gems: true };
  const end = await cat.browsePage({ type: "movie", sort: "rated" }, 2);
  assert.deepEqual(end && { rows: end.rows, more: end.more }, { rows: [], more: false }, "the last page ends the list");
});

test("Part 2 adult opt-in: veraCatalog sends includeAdult=1 only when opted in and not kids/maxAge, and propagates isAdult", async () => {
  let adultOn = false;
  let kids = false;
  let kidsAge = 0;
  const urls = [];
  const host = {
    viewer: {
      isKids: () => kids,
      kidsAge: () => kidsAge,
      allowAdult: () => !kids && !(kidsAge > 0) && adultOn,
    },
    settings: () => ({}),
    catalogEndpoint: () => "https://cat.test",
    hasFetch: () => true,
  };
  const cat = createCatalog({
    host,
    search: {},
    genres: veraGenres,
    endpoint: "https://cat.test",
    fetch: async (url) => {
      urls.push(String(url));
      return {
        ok: true,
        status: 200,
        json: async () => ({
          items: [{ media: "tv", tmdbId: 96444, imdbId: "tt11595706", title: "Adult Anime", releaseDate: "2020-01-01", posterPath: "/a.jpg", genreIds: [16], score: 750, isAdult: true, scores: {} }],
          neighbors: [{ media: "tv", tmdbId: 99071, imdbId: "tt13370404", title: "Adult Neighbor", releaseDate: "2021-01-01", posterPath: "/b.jpg", genreIds: [16], score: 700, isAdult: true, sim: 500, scores: {} }],
          more: false,
        }),
      };
    },
  });

  // Default (adult off): no includeAdult param
  const pDefault = cat.browseQueryParams({ type: "anime", sort: "rated" }, 1);
  assert.equal(pDefault.includeAdult, undefined);

  // Opt-in ON (adult profile): sends includeAdult=1 on browse, neighbors, franchise, and propagates adult: true
  adultOn = true;
  const pOptIn = cat.browseQueryParams({ type: "anime", sort: "rated" }, 1);
  assert.equal(pOptIn.includeAdult, "1");
  const page = await cat.browsePage({ type: "anime", sort: "rated" }, 1);
  assert.equal(page.rows[0].t.adult, true, "toTmdbRow must preserve isAdult into t.adult");
  const nb = await cat.fetchNeighbors("tv", 96444);
  assert.equal(nb[0].adult, true, "neighborRow must preserve isAdult into adult");
  await cat.fetchFranchise("tvdb:1");
  assert.ok(urls.some((u) => u.includes("/v1/query") && u.includes("includeAdult=1")));
  assert.ok(urls.some((u) => u.includes("/v1/neighbors/tv:96444") && u.includes("includeAdult=1")));
  assert.ok(urls.some((u) => u.includes("/v1/franchise/tvdb%3A1") && u.includes("includeAdult=1")));

  // Kids / maxAge ALWAYS strip includeAdult even when explicitly passed
  kids = true;
  assert.equal(cat.browseQueryParams({ type: "anime", sort: "rated" }, 1, { isKids: true, includeAdult: true }).includeAdult, undefined);
  assert.equal(cat.browseQueryParams({ type: "anime", sort: "rated" }, 1, { isKids: true, includeAdult: true }).kidsSafe, "1");
  kids = false;
  kidsAge = 16;
  assert.equal(cat.browseQueryParams({ type: "anime", sort: "rated" }, 1, { kidsAge: 16, includeAdult: true }).includeAdult, undefined);
  assert.equal(cat.browseQueryParams({ type: "anime", sort: "rated" }, 1, { kidsAge: 16, includeAdult: true }).maxAge, "16");
});

test("Part 2 Round 1 fixes: Billboard cache split, adult custom Mood AniList isAdult:true, and More Like adult opt-in/cache split", async () => {
  const { createBillboardAi } = await import("../../ai/billboard.js");
  const { createMoodSources } = await import("../../reco/moods/sources.js");
  const { createMoreLike } = await import("../../reco/more-like.js");

  // 1. Billboard cache isolates opted-in :ad keys from default and clears across stremioIds with "*"
  const mem = new Map();
  const bbAi = createBillboardAi({
    client: {
      billboardAiEnabled: () => true,
      cacheTag: () => "tag1",
      readStore: (k) => mem.get(k) || { v: 1, items: {} },
      writeStore: (k, v) => mem.set(k, v),
    },
  });
  assert.equal(bbAi.billboardCacheKey("v1", "mixed", "s1", false), "v1:s1:mixed:tag1");
  assert.equal(bbAi.billboardCacheKey("v1", "mixed", "s1", true), "v1:s1:mixed:tag1:ad");
  bbAi.writeBillboardCache("v1", "mixed", [{ id: "tt1", adult: true }], "s1", null, true);
  bbAi.writeBillboardCache("v1", "mixed", [{ id: "tt2" }], "s2", null, true);
  assert.equal(bbAi.readBillboardCache("v1", "mixed", "s1", false), null, "opted-out read must not see :ad billboard");
  assert.equal(bbAi.readBillboardCache("v1", "mixed", "s1", true)?.[0]?.id, "tt1");
  bbAi.clearBillboardCache("v1", "*");
  assert.equal(bbAi.readBillboardCache("v1", "mixed", "s1", true), null);
  assert.equal(bbAi.readBillboardCache("v1", "mixed", "s2", true), null);

  // 2. Moods sources queries AniList with isAdult:true (perPage 50 + OVA + page 2) for custom includeAdult Mood, omits isAdult for general opt-in, isAdult:false by default
  const queries = [];
  const src = createMoodSources({
    host: { hasFetch: () => true, viewer: { current: () => ({ id: "v1" }), isKids: () => false, kidsAge: () => 0, allowAdult: () => true }, settings: () => ({}), apiKey: () => "k" },
    search: { get: async () => ({ results: [] }) },
    anilist: {
      query: async (q, vars) => {
        queries.push({ q, vars });
        if (q.includes("isAdult:true,") && vars.page === 1) {
          return { ok: true, data: { Page: { media: Array.from({ length: 50 }, (_, i) => ({ id: 1000 + i, format: "OVA", title: { romaji: `Adult ${i}` }, genres: ["Hentai"], tags: [] })) } } };
        }
        return { ok: true, data: { Page: { media: [] } } };
      },
    },
  });
  await src.fetchAnilistCandidates({ id: "anime-vibes", custom: false }, { kids: false, includeAdult: false, wantMedia: "tv" });
  await src.fetchAnilistCandidates({ id: "anime-vibes", custom: false }, { kids: false, includeAdult: true, wantMedia: "tv" });
  await src.fetchAnilistCandidates({ id: "custom-1", custom: true, includeAdult: true }, { kids: false, includeAdult: true, wantMedia: null });
  assert.ok(queries[0].q.includes("isAdult:false,"), "default AniList mood query must keep isAdult:false");
  assert.equal(queries[0].vars.perPage, 20);
  assert.ok(!queries[1].q.includes("isAdult:"), "general opt-in AniList mood query omits isAdult to allow both");
  assert.ok(queries[2].q.includes("isAdult:true,"), "custom includeAdult mood must target isAdult:true on AniList");
  assert.equal(queries[2].vars.perPage, 50, "adult-only custom mood fetches 50 per page from AniList");
  assert.ok(queries[2].vars.formatIn.includes("OVA"), "adult-only custom mood includes OVAs when type=all");
  assert.equal(queries[3]?.vars?.page, 2, "adult-only custom mood paginates to page 2 when page 1 is full");

  const normalRules = src.buildGateRules({ id: "m1", custom: true, includeAdult: false }, {}, { kids: false, includeAdult: true });
  const adultOnlyRules = src.buildGateRules({ id: "m2", custom: true, includeAdult: true }, {}, { kids: false, includeAdult: true });
  assert.equal(normalRules.byMedia.tv.minVotes, 10);
  assert.equal(adultOnlyRules.adultOnlyMood, true);
  assert.equal(adultOnlyRules.byMedia.movie.minVotes, 0, "adult-only custom mood drops movie vote floor");
  assert.equal(adultOnlyRules.byMedia.tv.minVotes, 0, "adult-only custom mood drops tv vote floor");

  // 3. More Like drops adult candidates when off, keeps them when on, and splits moreCache keys (:ad)
  let adultOn = false;
  const catalogCalls = [];
  const ml = createMoreLike({
    host: {
      viewer: { current: () => ({ id: "v1" }), isKids: () => false, kidsAge: () => 0, allowAdult: () => adultOn },
      settings: () => ({ veraAiRerank: false }),
      apiKey: () => "tmdb-key",
      hasFetch: () => true,
      hasKeep: () => false,
      hasHistory: () => false,
    },
    search: {
      viewerStillActive: () => () => true,
      libraryFlags: async () => new Map(),
      tmdbFind: async () => ({ tv_results: [{ id: 100 }] }),
      imdb: async (_m, id) => (id === 201 ? "tt0000201" : "tt0000202"),
      get: async (path) => {
        if (path === "tv/100") {
          return {
            id: 100,
            name: "Seed Anime",
            original_language: "ja",
            genres: [{ id: 16, name: "Animation" }],
            keywords: { results: [] },
            credits: { crew: [] },
            recommendations: {
              success: true,
              results: [
                { id: 201, name: "Safe Pick", poster_path: "/s.jpg", first_air_date: "2020-01-01", genre_ids: [16], vote_average: 8.0, vote_count: 500, adult: false },
                { id: 202, name: "Adult Pick", poster_path: "/a.jpg", first_air_date: "2020-01-01", genre_ids: [16], vote_average: 8.2, vote_count: 500, adult: true },
              ],
            },
            similar: { success: true, results: [] },
          };
        }
        return { results: [] };
      },
    },
    catalog: {
      fetchNeighbors: async (_m, _id, opts) => { catalogCalls.push(opts); return []; },
      fetchFranchise: async () => null,
    },
  });
  ml.moreVideos = async () => [];

  adultOn = false;
  const resOff = await ml.more("series", "tt0000100");
  assert.deepEqual(resOff.like.map((x) => x.id), ["tt0000201"], "default More Like drops adult candidates");
  assert.equal(catalogCalls[0].includeAdult, false);

  adultOn = true;
  const resOn = await ml.more("series", "tt0000100");
  assert.deepEqual(resOn.like.map((x) => x.id).sort(), ["tt0000201", "tt0000202"], "opted-in More Like keeps adult candidates and misses default cache");
  assert.equal(catalogCalls[1].includeAdult, true);

  adultOn = false;
  const resBackOff = await ml.more("series", "tt0000100");
  assert.deepEqual(resBackOff.like.map((x) => x.id), ["tt0000201"], "opting back out never leaks cached :ad More Like picks");
});
