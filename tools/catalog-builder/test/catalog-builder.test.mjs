import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { DatabaseSync } from "node:sqlite";

import { veraGenres } from "../../../vera/reco/genres.js";
import {
  GENRE_BITS,
  SUBGENRE_BITS,
  decodeAwardsMask,
  decodeGenreMask,
  decodeSubgenreMasks,
  encodeAwardsMask,
  encodeGenreMask,
  encodeMediaGenreMasks,
  encodeSubgenreMasks,
  shardOf,
  NEIGHBOR_SHARD_BITS,
  matchTitleSubgenres,
  titlePk,
} from "../../catalog-shared/taxonomy.mjs";
import {
  buildNeighborGraph,
  featureSim,
  featureTagOf,
  filterNeighborsForAudience,
  neighborScore,
  relationSim,
  MIN_NEIGHBOR_SIM,
} from "../neighbors.mjs";
import { inferSourceMaterial, loadWikidataEnrichment } from "../sources/wikidata.mjs";
import { buildAnimeRollups, fetchAnilistMedia, loadFribbAnimeMap } from "../sources/anime.mjs";
import { buildCanonicalFranchises, DEFAULT_OVERRIDES_PATH, fetchTmdbCollectionExtraParts, loadFranchiseOverrides, loadTvdbFranchises } from "../sources/tvdb.mjs";
import { MAX_SHARD_BYTES } from "../delta.mjs";
import {
  VOTELESS_CONF_CAP,
  allowedForKidsAge,
  calibrateLinear,
  computeComposite,
  AWARD_GROUPS,
  GEM_BANDS,
  awardCeremonies,
  bandFactor,
  computeGemScore,
  corroborated,
  eraBoost,
  gemGenreBlocked,
  ratedKey,
  solidRatings,
  computeKidsMeta,
  computePopularity,
  extractCertAndAge,
  ratingAge,
  rollupAnimeSeasons,
  scoreTitle,
  shrinkScore,
} from "../../catalog-shared/scoring.mjs";
import { aggregateEpisodeStats } from "../sources/imdb.mjs";
import { createTmdbClient, openTmdbCache } from "../sources/tmdb.mjs";
import { D1_ROW_COST, audienceChanged, audienceSig, gemFollowUpChanged, generateDeltaSql, mustApply, stampRecordHashes } from "../delta.mjs";
import { createD1Mock } from "../../catalog-worker/d1-mock.mjs";
import { assembleCatalogRecord, runCatalogBuild } from "../build.mjs";

function writeGzipTsv(path, lines) {
  writeFileSync(path, gzipSync(Buffer.from(lines.join("\n") + "\n", "utf8")));
}

function buildTestFixtures(dir, { imdbVotesBump = 0, imdbRatingBump = 0 } = {}) {
  mkdirSync(dir, { recursive: true });

  // 1. IMDb title.ratings.tsv.gz
  writeGzipTsv(join(dir, "title.ratings.tsv.gz"), [
    "tconst\taverageRating\tnumVotes",
    `tt0068646\t${(9.2 + imdbRatingBump).toFixed(1)}\t${2000000 + imdbVotesBump}`, // The Godfather (classic blockbuster)
    "tt9000001\t8.4\t18000",   // Indie Hidden Gem movie
    "tt9000002\t8.8\t45000",   // Great TV Drama (2 seasons, improving)
    "tt9000003\t8.6\t32000",   // Great Anime TV (2 AniList seasons)
    "tt9000004\t7.8\t9000",    // Adult unrated Animation (MUST fail kids_safe!)
    "tt9000005\t7.9\t25000",   // Family Kids movie (G)
    "tt9000006\t8.1\t50000",   // PG-13 Spider-Man movie (part of collection)
    "tt9000007\t8.3\t60000",   // PG-13 Spider-Man 2 (part of collection)
    "tt9000008\t7.7\t12000",   // Recent theatrical-only movie (within 90d, no digital date)
    "tt0017136\t8.3\t185000",  // Metropolis (1927, decade=1900 classic)
    // Episode ratings for tt9000002 (6 episodes across 2 seasons: S1 ~7.8, S2 ~9.0 -> positive trend)
    "tt9900001\t7.7\t1200",
    "tt9900002\t7.8\t1100",
    "tt9900003\t7.9\t1150",
    "tt9900004\t8.9\t1500",
    "tt9900005\t9.0\t1600",
    "tt9900006\t9.2\t2100",
  ]);

  // 2. IMDb title.basics.tsv.gz
  writeGzipTsv(join(dir, "title.basics.tsv.gz"), [
    "tconst\ttitleType\tprimaryTitle\toriginalTitle\tisAdult\tstartYear\tendYear\truntimeMinutes\tgenres",
    "tt0068646\tmovie\tThe Godfather\tThe Godfather\t0\t1972\t\\N\t175\tCrime,Drama",
    "tt9000001\tmovie\tQuiet Lantern\tQuiet Lantern\t0\t2021\t\\N\t98\tDrama,Comedy",
    "tt9000002\ttvSeries\tSignal Peak\tSignal Peak\t0\t2022\t2024\t50\tCrime,Drama,Mystery",
    "tt9000003\ttvSeries\tTea & Clouds\tTea & Clouds\t0\t2023\t2024\t24\tAnimation,Comedy",
    "tt9000004\ttvSeries\tDark Mecha Unrated\tDark Mecha Unrated\t0\t2020\t2021\t24\tAnimation,Sci-Fi",
    "tt9000005\tmovie\tSunny Bear\tSunny Bear\t0\t2019\t\\N\t85\tAnimation,Family",
    "tt9000006\tmovie\tSpider-Man: Dawn\tSpider-Man: Dawn\t0\t2018\t\\N\t120\tAction,Adventure",
    "tt9000007\tmovie\tSpider-Man: Horizon\tSpider-Man: Horizon\t0\t2021\t\\N\t130\tAction,Adventure",
    "tt9000008\tmovie\tCinema Only Now\tCinema Only Now\t0\t2026\t\\N\t115\tDrama,Thriller",
    "tt0017136\tmovie\tMetropolis\tMetropolis\t0\t1927\t\\N\t153\tDrama,Sci-Fi",
  ]);

  // 3. IMDb title.episode.tsv.gz
  writeGzipTsv(join(dir, "title.episode.tsv.gz"), [
    "tconst\tparentTconst\tseasonNumber\tepisodeNumber",
    "tt9900001\ttt9000002\t1\t1",
    "tt9900002\ttt9000002\t1\t2",
    "tt9900003\ttt9000002\t1\t3",
    "tt9900004\ttt9000002\t2\t1",
    "tt9900005\ttt9000002\t2\t2",
    "tt9900006\ttt9000002\t2\t3",
  ]);

  // 4. Fribb anime-lists (exercises both 2026 array/object schema AND legacy scalar schema!)
  writeFileSync(join(dir, "fribb.json"), JSON.stringify([
    { anilist_id: 5001, type: "TV", imdb_id: ["tt9000003"], themoviedb_id: { tv: 3003 }, tvdb_id: 7003, mal_id: 8003 },
    { anilist_id: 5002, type: "TV", imdb_id: "tt9000003", themoviedb_id: 3003, thetvdb_id: 7003, mal_id: 8004 }, // Season 2 -> same parent!
    { anilist_id: 5003, type: "TV", imdb_id: ["tt9000004"], themoviedb_id: { tv: 3004 } }, // Unrated dark anime
    { anilist_id: 5099, type: "MOVIE", imdb_id: ["tt9000003"], themoviedb_id: { movie: [3003] } }, // Format mismatch -> must be skipped when AniList node is TV!
  ]));

  // 5. AniList media fixture
  writeFileSync(join(dir, "anilist.json"), JSON.stringify([
    {
      id: 5001, idMal: 8003, format: "TV", meanScore: 86, popularity: 120000, isAdult: false,
      genres: ["Slice of Life", "Comedy"],
      tags: [
        { name: "Iyashikei", rank: 94, isMediaSpoiler: false },
        { name: "Found Family", rank: 78, isMediaSpoiler: false },
        { name: "Secret Plot Twist", rank: 90, isMediaSpoiler: true },
      ],
      studios: { nodes: [{ name: "Kyoto Animation" }] },
      relations: { edges: [{ relationType: "SPIN_OFF", node: { id: 5003, type: "ANIME", format: "TV" } }] },
    },
    {
      id: 5002, idMal: 8004, format: "TV", meanScore: 88, popularity: 95000, isAdult: false,
      genres: ["Slice of Life"],
      tags: [{ name: "Iyashikei", rank: 96, isMediaSpoiler: false }],
      studios: { nodes: [{ name: "Kyoto Animation" }] },
      relations: { edges: [] },
    },
    {
      id: 5003, format: "TV", meanScore: 79, popularity: 40000, isAdult: false,
      genres: ["Sci-Fi", "Mecha"],
      tags: [
        { name: "Real Robot", rank: 85, isMediaSpoiler: false },
        { name: "Gore", rank: 82, isMediaSpoiler: true }, // Spoiler gore tag MUST still block kids!
      ],
      studios: { nodes: [{ name: "Sunrise" }] },
      relations: { edges: [] },
    },
    {
      id: 5099, format: "TV", meanScore: 10, popularity: 500, isAdult: true,
      genres: ["Hentai"], tags: [], studios: { nodes: [] }, relations: { edges: [] },
    },
  ]));

  // 6. TVmaze fixture
  writeFileSync(join(dir, "tvmaze.json"), JSON.stringify([
    {
      id: 41002,
      externals: { imdb: "tt9000002", thetvdb: 7002 },
      status: "Ended",
      averageRuntime: 50,
      genres: ["Drama", "Crime", "Mystery"],
      rating: { average: 8.5 },
      network: { name: "HBO" },
    },
  ]));

  // 7. TMDB details fixture
  writeFileSync(join(dir, "tmdb.json"), JSON.stringify({
    "movie:238": {
      id: 238, title: "The Godfather", original_title: "The Godfather",
      release_date: "1972-03-14", status: "Released", runtime: 175,
      original_language: "en", origin_country: ["US"], poster_path: "/godfather.jpg", backdrop_path: "/gf_bg.jpg",
      overview: "An aging patriarch transfers control of his clandestine empire.",
      adult: false, vote_average: 8.7, vote_count: 20000, popularity: 180,
      genres: [{ id: 18, name: "Drama" }, { id: 80, name: "Crime" }],
      keywords: { keywords: [{ id: 10051, name: "heist" }] },
      credits: { crew: [{ id: 1776, name: "Francis Ford Coppola", job: "Director" }], cast: [{ id: 3084, name: "Marlon Brando" }] },
      production_companies: [{ id: 4, name: "Paramount Pictures", origin_country: "US" }],
      release_dates: { results: [{ iso_3166_1: "US", release_dates: [{ type: 3, release_date: "1972-03-14", certification: "R" }] }] },
      external_ids: { imdb_id: "tt0068646" },
    },
    "movie:1001": {
      id: 1001, title: "Quiet Lantern", original_title: "Quiet Lantern",
      release_date: "2021-05-10", status: "Released", runtime: 98,
      original_language: "fr", origin_country: ["FR"], poster_path: "/lantern.jpg", backdrop_path: "/lantern_bg.jpg",
      overview: "A warm cozy story of found family in a quiet village.",
      adult: false, vote_average: 8.2, vote_count: 420, popularity: 12,
      genres: [{ id: 18, name: "Drama" }, { id: 35, name: "Comedy" }],
      keywords: { keywords: [{ id: 240315, name: "cozy" }, { id: 10683, name: "coming of age" }] },
      credits: { crew: [{ id: 2, name: "Claire Director", job: "Director" }], cast: [] },
      production_companies: [{ id: 41077, name: "A24", origin_country: "US" }],
      release_dates: { results: [{ iso_3166_1: "US", release_dates: [{ type: 4, release_date: "2021-08-01", certification: "PG" }] }] },
      external_ids: { imdb_id: "tt9000001" },
    },
    "tv:2002": {
      id: 2002, name: "Signal Peak", original_name: "Signal Peak",
      first_air_date: "2022-04-01", status: "Ended", episode_run_time: [50], number_of_seasons: 2, number_of_episodes: 6,
      original_language: "en", origin_country: ["US"], poster_path: "/signal.jpg", backdrop_path: "/signal_bg.jpg",
      overview: "Neo-noir detective mystery across two tightly written seasons.",
      adult: false, vote_average: 8.5, vote_count: 900, popularity: 55,
      genres: [{ id: 80, name: "Crime" }, { id: 9648, name: "Mystery" }, { id: 10759, name: "Action & Adventure" }],
      keywords: { results: [{ id: 703, name: "detective" }, { id: 1568, name: "undercover" }] },
      created_by: [{ id: 501, name: "Vince Showrunner" }],
      networks: [{ id: 49, name: "HBO", origin_country: "US" }, { id: 2, name: "ABC", origin_country: "US" }],
      production_companies: [{ id: 2, name: "Walt Disney Pictures", origin_country: "US" }],
      content_ratings: { results: [{ iso_3166_1: "US", rating: "TV-MA" }] },
      external_ids: { imdb_id: "tt9000002", tvdb_id: 7002 },
    },
    "tv:3003": {
      id: 3003, name: "Tea & Clouds", original_name: "Ocha to Kumo",
      first_air_date: "2023-01-10", status: "Ended", episode_run_time: [24], number_of_seasons: 2, number_of_episodes: 24,
      original_language: "ja", origin_country: ["JP"], poster_path: "/tea.jpg", backdrop_path: "/tea_bg.jpg",
      overview: "Gentle healing slice of life anime in the mountains.",
      adult: false, vote_average: 8.4, vote_count: 300, popularity: 42,
      genres: [{ id: 16, name: "Animation" }, { id: 35, name: "Comedy" }, { id: 10751, name: "Family" }],
      keywords: { results: [{ id: 210024, name: "anime" }] },
      networks: [{ id: 614, name: "Tokyo MX", origin_country: "JP" }],
      production_companies: [{ id: 5438, name: "Kyoto Animation", origin_country: "JP" }],
      content_ratings: { results: [{ iso_3166_1: "US", rating: "TV-PG" }] },
      external_ids: { imdb_id: "tt9000003", tvdb_id: 7003 },
    },
    "tv:3004": {
      id: 3004, name: "Dark Mecha Unrated", original_name: "Dark Mecha",
      first_air_date: "2020-07-01", status: "Ended", episode_run_time: [24], number_of_seasons: 1, number_of_episodes: 12,
      original_language: "ja", origin_country: ["JP"], poster_path: "/mecha.jpg", backdrop_path: "/mecha_bg.jpg",
      overview: "Unrated animated sci-fi mecha.",
      adult: false, vote_average: 7.6, vote_count: 180, popularity: 20,
      genres: [{ id: 16, name: "Animation" }, { id: 10765, name: "Sci-Fi & Fantasy" }],
      keywords: { results: [{ id: 14544, name: "robot" }] },
      content_ratings: { results: [] }, // UNRATED!
      external_ids: { imdb_id: "tt9000004" },
    },
    "movie:1005": {
      id: 1005, title: "Sunny Bear", original_title: "Sunny Bear",
      release_date: "2019-06-15", status: "Released", runtime: 85,
      original_language: "en", origin_country: ["US"], poster_path: "/bear.jpg", backdrop_path: "/bear_bg.jpg",
      overview: "A cheerful bear adventure for all ages.",
      adult: false, vote_average: 7.7, vote_count: 600, popularity: 30,
      genres: [{ id: 16, name: "Animation" }, { id: 10751, name: "Family" }],
      keywords: { keywords: [] },
      release_dates: { results: [{ iso_3166_1: "US", release_dates: [{ type: 4, release_date: "2019-09-01", certification: "G" }] }] },
      external_ids: { imdb_id: "tt9000005" },
    },
    "movie:1006": {
      id: 1006, title: "Spider-Man: Dawn", original_title: "Spider-Man: Dawn",
      release_date: "2018-07-04", status: "Released", runtime: 120,
      original_language: "en", origin_country: ["US"], poster_path: "/sm1.jpg", backdrop_path: "/sm1_bg.jpg",
      overview: "Web-slinging hero begins.",
      adult: false, vote_average: 7.9, vote_count: 4500, popularity: 95,
      genres: [{ id: 28, name: "Action" }, { id: 12, name: "Adventure" }],
      keywords: { keywords: [{ id: 9715, name: "superhero" }] },
      belongs_to_collection: { id: 900, name: "Spider-Man Dawn Collection" },
      production_companies: [{ id: 2, name: "Walt Disney Pictures", origin_country: "US" }],
      release_dates: { results: [{ iso_3166_1: "US", release_dates: [{ type: 4, release_date: "2018-10-01", certification: "PG-13" }] }] },
      external_ids: { imdb_id: "tt9000006" },
    },
    "movie:1007": {
      id: 1007, title: "Spider-Man: Horizon", original_title: "Spider-Man: Horizon",
      release_date: "2021-12-17", status: "Released", runtime: 130,
      original_language: "en", origin_country: ["US"], poster_path: "/sm2.jpg", backdrop_path: "/sm2_bg.jpg",
      overview: "The multiverse sequel.",
      adult: false, vote_average: 8.2, vote_count: 6200, popularity: 110,
      genres: [{ id: 28, name: "Action" }, { id: 12, name: "Adventure" }],
      keywords: { keywords: [{ id: 9715, name: "superhero" }, { id: 4379, name: "time travel" }] },
      belongs_to_collection: { id: 900, name: "Spider-Man Dawn Collection" },
      release_dates: { results: [{ iso_3166_1: "US", release_dates: [{ type: 4, release_date: "2022-03-15", certification: "PG-13" }] }] },
      external_ids: { imdb_id: "tt9000007" },
    },
    "movie:1008": {
      id: 1008, title: "Cinema Only Now", original_title: "Cinema Only Now",
      release_date: "2026-11-20", status: "Released", runtime: 115,
      original_language: "en", origin_country: ["US"], poster_path: "/cinema.jpg", backdrop_path: "/cinema_bg.jpg",
      overview: "Currently playing exclusively in theaters.",
      adult: false, vote_average: 7.8, vote_count: 800, popularity: 150,
      genres: [{ id: 18, name: "Drama" }, { id: 53, name: "Thriller" }],
      keywords: { keywords: [] },
      release_dates: { results: [{ iso_3166_1: "US", release_dates: [{ type: 3, release_date: "2026-11-20", certification: "R" }] }] },
      external_ids: { imdb_id: "tt9000008" },
    },
    "movie:19": {
      id: 19, title: "Metropolis", original_title: "Metropolis",
      release_date: "1927-01-10", status: "Released", runtime: 153,
      original_language: "de", origin_country: ["DE"], poster_path: "/metro.jpg", backdrop_path: "/metro_bg.jpg",
      overview: "Classic silent sci-fi dystopia.",
      adult: false, vote_average: 8.1, vote_count: 2700, popularity: 25,
      genres: [{ id: 18, name: "Drama" }, { id: 878, name: "Sci-Fi" }],
      keywords: { keywords: [{ id: 4565, name: "dystopia" }] },
      release_dates: { results: [{ iso_3166_1: "US", release_dates: [{ type: 3, release_date: "1927-03-06", certification: "NR" }] }] },
      external_ids: { imdb_id: "tt0017136" },
    },
  }));
}

test("frozen taxonomy stays in 1:1 parity with vera/reco/genres.js and fits strictly in 31-bit non-negative ints", () => {
  for (const gidStr of Object.keys(veraGenres.TMDB_GENRE_NAMES)) {
    const bit = GENRE_BITS[Number(gidStr)];
    assert.ok(Number.isInteger(bit) && bit >= 0 && bit < 31, `Genre ${gidStr} missing or out of 31-bit range`);
  }
  assert.equal(new Set(Object.values(GENRE_BITS)).size, Object.keys(GENRE_BITS).length, "Duplicate genre bits");

  for (const sgKey of Object.keys(veraGenres.SUBGENRES)) {
    const bit = SUBGENRE_BITS[sgKey];
    assert.ok(Number.isInteger(bit) && bit >= 0 && bit < 62, `Subgenre ${sgKey} missing or out of 62-bit range`);
  }
  assert.equal(new Set(Object.values(SUBGENRE_BITS)).size, Object.keys(SUBGENRE_BITS).length, "Duplicate subgenre bits");

  const fullGenreMask = encodeGenreMask(Object.keys(GENRE_BITS).map(Number));
  assert.ok(fullGenreMask > 0 && fullGenreMask < 2 ** 31);

  const allSub = Object.keys(SUBGENRE_BITS);
  const { lo, hi } = encodeSubgenreMasks(allSub);
  assert.ok(lo > 0 && lo < 2 ** 31);
  assert.ok(hi > 0 && hi < 2 ** 31);
  assert.deepEqual(decodeSubgenreMasks(lo, hi).sort(), [...allSub].sort());

  // Movie <-> TV genre translation
  const actionMasks = encodeMediaGenreMasks([28]);
  assert.notEqual(actionMasks.movieMask, 0);
  assert.equal(actionMasks.tvMask, encodeGenreMask([10759]));
});

test("CatalogScoringSpec Lean 4 parity: calibration, shrinkage, permutation invariance, voteless cap, gemScore anti-pop", () => {
  // Calibration monotonicity
  assert.ok(calibrateLinear(600, 300, 920, 180, 985) <= calibrateLinear(800, 300, 920, 180, 985));
  assert.equal(shrinkScore(900, 0, 650, 1000), 650);

  // Permutation invariance of compositeScore & scoreConf
  const sources = [
    { cal: 910, votes: 45000, baseWeight: 3200, priorScore: 680, priorM: 1000, voteless: false },
    { cal: 870, votes: 900, baseWeight: 1500, priorScore: 675, priorM: 120, voteless: false },
    { cal: 880, votes: 0, baseWeight: 450, priorScore: 660, priorM: 0, voteless: true },
  ];
  const base = computeComposite(sources);
  const perms = [
    [sources[0], sources[2], sources[1]],
    [sources[1], sources[0], sources[2]],
    [sources[1], sources[2], sources[0]],
    [sources[2], sources[0], sources[1]],
    [sources[2], sources[1], sources[0]],
  ];
  for (const p of perms) {
    assert.deepEqual(computeComposite(p), base);
  }
  assert.ok(base.score >= 0 && base.score <= 1000);
  assert.ok(base.scoreConf >= 0 && base.scoreConf <= 1000);

  // Voteless sources alone are capped at VOTELESS_CONF_CAP (150)
  const vl = computeComposite([{ cal: 950, votes: 0, baseWeight: 600, priorScore: 650, priorM: 0, voteless: true }]);
  assert.equal(vl.scoreConf, VOTELESS_CONF_CAP);

  // Popularity: a famous classic (2M IMDb votes, tiny TMDB pop) sits above every gem band.
  const godfather = scoreTitle({ media: "movie", imdbR: 920, imdbV: 2000000, tmdbR: 870, tmdbV: 20000, tmdbPop: 5 });
  assert.ok(godfather.pop >= GEM_BANDS.movie.d, `Expected mainstream pop for Godfather, got ${godfather.pop}`);
  assert.equal("gemScore" in godfather, false, "gem score needs genres/year/awards: build.mjs computes it");
});

function gemOf(rec, extra = {}) {
  const isTv = rec.media === "tv";
  const s = scoreTitle(rec);
  return computeGemScore({ score: s.score, conf: s.scoreConf, pop: s.pop, year: 2010, isTv, genres: [18],
    solid: solidRatings(isTv, rec), ceremonies: 0, ...extra });
}

test("Hidden Gem v2 parity with CatalogScoringSpec.lean section 4", () => {
  // Band shape (bandFactor_zero_mainstream / _zero_obscure / _plateau)
  const m = GEM_BANDS.movie;
  assert.equal(bandFactor(m, m.a), 0);
  assert.equal(bandFactor(m, m.d), 0);
  assert.equal(bandFactor(m, 1000), 0);
  for (const p of [m.b, 700, m.c]) assert.equal(bandFactor(m, p), 1000);
  assert.equal(bandFactor(m, (m.a + m.b) / 2), 500);
  assert.ok(bandFactor(m, m.c + 10) > bandFactor(m, m.c + 40), "anti-popularity above the plateau");
  assert.equal(GEM_BANDS.tv.c < m.c, true);

  // Era boost (eraBoost_modern / _le_cap / _anti_year)
  assert.equal(eraBoost(0), 0);
  assert.equal(eraBoost(2005), 0);
  assert.equal(eraBoost(1990), 20);
  assert.equal(eraBoost(1920), 90);

  // Corroboration: two well-voted databases agreeing within 1.2 points
  assert.deepEqual(solidRatings(false, { imdbR: 840, imdbV: 2999, tmdbR: 820, tmdbV: 400 }), [820]);
  assert.deepEqual(solidRatings(true, { imdbR: 840, imdbV: 1500, tmdbR: 820, tmdbV: 40 }), [840, 820]);
  assert.deepEqual(solidRatings(false, { alR: 860, alV: 5000, imdbR: 0, imdbV: 90000 }), [860]);
  assert.equal(corroborated([840]), false);
  assert.equal(corroborated([840, 720]), true);
  assert.equal(corroborated([840, 719]), false);

  // Blocked genres: talk/news/reality/soap, and concert films (Music + Documentary)
  for (const g of [10767, 10763, 10764, 10766]) assert.equal(gemGenreBlocked([18, g]), true);
  assert.equal(gemGenreBlocked([10402, 99]), true);
  assert.equal(gemGenreBlocked([10402]), false);
  assert.equal(gemGenreBlocked([99]), false);

  // A known-but-not-mainstream indie with agreeing ratings is a gem; the Godfather is not.
  const indie = { media: "movie", imdbR: 840, imdbV: 40000, tmdbR: 820, tmdbV: 1000, tmdbPop: 10 };
  const indieGem = gemOf(indie);
  assert.equal(indieGem, scoreTitle(indie).score, "on the plateau the gem score is the rating");
  // Fewer votes sits on the rising edge: still a gem, ranked lower.
  const smaller = gemOf({ ...indie, imdbV: 15000, tmdbV: 350 });
  assert.ok(smaller > 0 && smaller < indieGem, `Expected rising-edge gem, got ${smaller}`);
  assert.equal(gemOf({ media: "movie", imdbR: 920, imdbV: 2000000, tmdbR: 870, tmdbV: 20000, tmdbPop: 5 }), 0);
  // One database alone (or two that disagree) is never enough.
  assert.equal(gemOf({ ...indie, tmdbV: 100 }), 0);
  assert.equal(gemOf({ ...indie, tmdbR: 700 }), 0);
  // Weak or thin titles, and blocked genres, score 0 even inside the band.
  assert.equal(gemOf({ ...indie, imdbR: 700, tmdbR: 690 }), 0);
  assert.equal(gemOf(indie, { genres: [10767] }), 0);
  assert.equal(gemOf(indie, { conf: 349 }), 0);
  // Documentaries count at 85 %.
  assert.equal(gemOf(indie, { genres: [99] }), Math.floor((indieGem * 850) / 1000));

  // Awards: +15 per ceremony, at most 3, and never rescue an ineligible title.
  assert.equal(gemOf(indie, { ceremonies: 1 }), Math.min(1000, indieGem + 15));
  assert.equal(gemOf(indie, { ceremonies: 9 }), Math.min(1000, indieGem + 45));
  assert.equal(gemOf({ ...indie, tmdbR: 700 }, { ceremonies: 9 }), 0);
  // Older titles get the era boost: an obscure 1960s film climbs into the band.
  const quiet = { score: 860, conf: 600, pop: 430, isTv: false, genres: [18], solid: [860, 850], ceremonies: 0 };
  assert.equal(computeGemScore({ ...quiet, year: 2015 }), 0);
  assert.ok(computeGemScore({ ...quiet, year: 1962 }) > 0);
  // A blockbuster at the vote cap with no trending score is never a gem (vote_cap_never_gem): votePop alone
  // reaches 950, the movie band's top edge, whatever its TMDB popularity.
  const blockbusterPop = computePopularity({ imdbV: 2_000_000, tmdbV: 30_000, tmdbPop: 0, media: "movie" });
  assert.equal(blockbusterPop, 950);
  assert.equal(GEM_BANDS.movie.d, 860);
  assert.equal(GEM_BANDS.tv.d, 840);
  assert.ok(GEM_BANDS.tv.c < GEM_BANDS.movie.c && GEM_BANDS.tv.d < GEM_BANDS.movie.d, "tvBand_closes_first");
  // mainstream_never_gem: popularity 860+ is out of both bands, even with the full era boost.
  for (const isTv of [false, true]) for (const year of [1950, 2010]) {
    assert.equal(computeGemScore({ ...quiet, isTv, pop: 860, year }), 0);
  }
  // A film at 870 had full credit on the old plateau (to 880); now it is out. 850 is on the new falling edge.
  assert.equal(computeGemScore({ ...quiet, pop: 870, year: 2009 }), 0);
  assert.equal(computeGemScore({ ...quiet, pop: 850, year: 2009 }), Math.floor((860 * 250) / 1000));
  assert.equal(computeGemScore({ ...quiet, isTv: true, pop: 840, year: 2015 }), 0);
  assert.equal(computeGemScore({ ...quiet, pop: blockbusterPop, year: 2008 }), 0);
  assert.equal(computeGemScore({ ...quiet, pop: blockbusterPop, year: 1962 }), 0);
});

test("Highest Rated awards tie-break parity with CatalogScoringSpec.lean section 4b", () => {
  assert.equal(awardCeremonies(0), 0);
  assert.equal(awardCeremonies(1), 1);      // Oscar winner
  assert.equal(awardCeremonies(3), 1);      // Oscar winner + nominee = one ceremony
  assert.equal(awardCeremonies(0x7ff), AWARD_GROUPS.length);
  assert.equal(AWARD_GROUPS.reduce((a, g) => a | g, 0), 0x7ff);
  assert.equal(AWARD_GROUPS.reduce((a, g) => a + g, 0), 0x7ff, "groups are disjoint");
  assert.equal(ratedKey(900, 0), 900);
  assert.equal(ratedKey(900, 9), 909);
  // ratedKey_respects_clear_gap: rated more than 9 higher always stays above.
  for (let c = 0; c <= 9; c++) assert.ok(ratedKey(910, 0) > ratedKey(900, c));
  assert.ok(ratedKey(905, 2) > ratedKey(906, 0), "near-ties go to the awarded title");
});

test("Kids safety & numeric maxAge parity: excludes unrated Animation-only & GROWN_GENRES, respects NR=null", () => {
  assert.equal(ratingAge("us", "NR"), null);
  assert.equal(ratingAge("us", "PG-13"), 13);
  assert.equal(ratingAge("uk", "12A"), 12);

  // Animation (16) alone with no rating MUST NOT pass unrated kids safety!
  const unratedAnim = computeKidsMeta({ media: "tv", isAdult: false, genreIds: [16], ageRating: null });
  assert.equal(unratedAnim.unratedKidsSafe, false);
  assert.equal(unratedAnim.kidsSafe, false);

  // Unrated Family + Mystery (GROWN_GENRES) MUST NOT pass unrated kids safety!
  const unratedMystery = computeKidsMeta({ media: "tv", isAdult: false, genreIds: [10751, 9648], ageRating: null });
  assert.equal(unratedMystery.unratedKidsSafe, false);

  // Unrated Family + Animation (no grown/banned genres) passes unrated kids safety
  const unratedFam = computeKidsMeta({ media: "movie", isAdult: false, genreIds: [16, 10751], ageRating: null });
  assert.equal(unratedFam.unratedKidsSafe, true);
  assert.equal(unratedFam.kidsSafe, true);

  // PG-13 (13) fails baseline <=12 and maxAge=7, passes maxAge=13
  const pg13 = computeKidsMeta({ media: "movie", isAdult: false, genreIds: [28, 12], ageRating: 13 });
  assert.equal(pg13.kidsSafe, false);
  assert.equal(allowedForKidsAge(7, pg13), false);
  assert.equal(allowedForKidsAge(13, pg13), true);

  // Banned genre overrides even a G rating!
  const bannedWithG = computeKidsMeta({ media: "movie", isAdult: false, genreIds: [27], ageRating: 0 });
  assert.equal(allowedForKidsAge(14, bannedWithG), false);

  // Cert priority: US wins over GB; NR ignored
  assert.deepEqual(
    extractCertAndAge("movie", {
      release_dates: {
        results: [
          { iso_3166_1: "GB", release_dates: [{ certification: "15" }] },
          { iso_3166_1: "US", release_dates: [{ certification: "PG-13" }] },
        ],
      },
    }),
    { cert: "PG-13", ageRating: 13 }
  );
});

test("AniList season rollup: max votes (no double-count) & spoiler tag still triggers kids block", () => {
  const rolled = rollupAnimeSeasons([
    {
      id: 1, scoreMilli: 850, votes: 100000, isAdult: false, genres: ["Action"],
      tags: [{ name: "Mecha", rank: 90, isSpoiler: false }, { name: "Gore", rank: 80, isSpoiler: true }],
    },
    {
      id: 2, scoreMilli: 900, votes: 80000, isAdult: false, genres: ["Sci-Fi"],
      tags: [{ name: "Space", rank: 70, isSpoiler: false }, { name: "WeakTag", rank: 40, isSpoiler: false }],
    },
  ]);
  // Max votes, NOT 180000!
  assert.equal(rolled.alV, 100000);
  // Spoiler Gore tag blocked kids AND stayed out of visibleTags
  assert.equal(rolled.anilistBlocked, true);
  assert.ok(!rolled.visibleTags.some((t) => t.name === "Gore"));
  assert.ok(!rolled.visibleTags.some((t) => t.name === "WeakTag"));
  assert.ok(rolled.visibleTags.some((t) => t.name === "Mecha"));
});

test("AniList tags come from the main entry only; genres and kids blocking read every entry (REV 173)", () => {
  const rolled = rollupAnimeSeasons([
    { id: 0, scoreMilli: 0, votes: 99999, isAdult: false, genres: [], tags: [{ name: "Ghost", rank: 99, isSpoiler: false }] },
    { id: 11, scoreMilli: 800, votes: 500, isAdult: false, genres: ["Drama"], tags: [{ name: "Philosophy", rank: 85, isSpoiler: false }, { name: "Gore", rank: 30, isSpoiler: true }] },
    { id: 12, scoreMilli: 820, votes: 9000, isAdult: false, genres: ["Action"], tags: [{ name: "Swordplay", rank: 90, isSpoiler: false }, { name: "Twist", rank: 70, isSpoiler: true }] },
    { id: 13, scoreMilli: 820, votes: 9000, isAdult: false, genres: ["Supernatural"], tags: [{ name: "Time Manipulation", rank: 95, isSpoiler: false }] },
  ]);
  assert.equal(rolled.anilistId, 12, "first entry with the most votes and a real id");
  assert.deepEqual(rolled.visibleTags.map((t) => t.name), ["Swordplay"]);
  assert.deepEqual([...rolled.genres].sort(), ["Action", "Drama", "Supernatural"]);
  assert.equal(rolled.anilistBlocked, true, "a minor entry's spoiler Gore still blocks kids");
  assert.deepEqual(rollupAnimeSeasons([{ id: 0, votes: 5, tags: [{ name: "Ghost", rank: 99 }] }]).visibleTags, []);
});

test("AniList studios: the main entry's come first, the other seasons' after", () => {
  const rolled = rollupAnimeSeasons([
    { id: 21, votes: 4000, studios: ["MAPPA", "Shared"] },
    { id: 22, votes: 9000, studios: [" Wit Studio ", "Shared", ""] },
    { id: 23, votes: 100, studios: ["CloverWorks", "Wit Studio"] },
  ]);
  assert.equal(rolled.anilistId, 22);
  assert.deepEqual(rolled.studios, ["Wit Studio", "Shared", "MAPPA", "CloverWorks"]);
  assert.deepEqual(rollupAnimeSeasons([{ id: 0, votes: 5, studios: ["Bones"] }]).studios, ["Bones"], "no main entry");
  assert.deepEqual(rollupAnimeSeasons([]).studios, []);
});

test("matchTitleSubgenres: strong evidence alone, weak concepts in pairs, discover keywords never (REV 173)", () => {
  const KW_LAWYER = 10909, KW_LEGAL_DRAMA = 222517, KW_ATMOSPHERIC = 155800;
  // Breaking Bad: the lawyer keyword is courtroom's discover keyword only.
  assert.ok(!matchTitleSubgenres({ tmdbKeywordIds: [KW_LAWYER], tagStrings: ["criminal lawyer", "lawyer"] }).includes("courtroom"));
  assert.ok(matchTitleSubgenres({ tmdbKeywordIds: [KW_LEGAL_DRAMA] }).includes("courtroom"));
  assert.ok(!matchTitleSubgenres({ tmdbKeywordIds: [KW_ATMOSPHERIC] }).includes("slow-burn"));
  // AniList retrieval genres don't tag; defining genres and listed tags do, whatever else the spec has.
  assert.ok(!matchTitleSubgenres({ anilistGenres: ["Mystery"] }).includes("noir"));
  assert.ok(!matchTitleSubgenres({ anilistGenres: ["Adventure"] }).includes("road-trip"));
  assert.ok(matchTitleSubgenres({ anilistGenres: ["Psychological"] }).includes("psychological"));
  assert.ok(matchTitleSubgenres({ anilistGenres: ["Mecha"] }).includes("mecha"));
  assert.ok(matchTitleSubgenres({ anilistTags: ["Time Manipulation"] }).includes("time-loop"));
  assert.ok(!matchTitleSubgenres({ anilistTags: ["Philosophy"] }).includes("slow-burn"));
  assert.ok(matchTitleSubgenres({ isMiniseries: true }).includes("miniseries"));
  assert.deepEqual(matchTitleSubgenres({}), []);
  // A retrieval-only keyword's name is weak evidence, never strong: Nature's discover keyword "nature" (18330)
  // alone tags nothing, even though "nature" is a weak concept and a tag string too.
  const nature = { id: 18330, name: "nature" };
  assert.ok(!matchTitleSubgenres({ tmdbKeywordIds: [nature.id], tagStrings: ["nature"], tmdbKeywords: [nature] }).includes("nature"));
  assert.ok(matchTitleSubgenres({ tmdbKeywordIds: [nature.id], tagStrings: ["nature", "animals"], tmdbKeywords: [nature] }).includes("nature"));
  // One tag string never counts as two weak concepts.
  assert.ok(!matchTitleSubgenres({ tagStrings: ["space war"] }).includes("space-opera"));
  assert.ok(!matchTitleSubgenres({ tagStrings: ["song and dance"] }).includes("musical"));
  // A keyword's raw and normalized names are one tag, not two weak cues.
  const sad = { id: 999001, name: "Song and Dance!" };
  assert.ok(!matchTitleSubgenres({ tmdbKeywordIds: [sad.id], tagStrings: ["song and dance", sad.name], tmdbKeywords: [sad] })
    .includes("musical"));
  // The key and label match a whole tag only.
  assert.ok(!matchTitleSubgenres({ tagStrings: ["human nature"] }).includes("nature"));
  assert.ok(!matchTitleSubgenres({ tagStrings: ["monster truck"] }).includes("monster"));
  assert.ok(matchTitleSubgenres({ tagStrings: ["Nature"] }).includes("nature"));
});

test("End-to-end offline catalog build, two-hash score-only delta, daily patch-in-place, and R2 shards", async () => {
  const tmp = mkdtempSync(join(tmpdir(), "vera-cat-build-"));
  try {
    const fx1 = join(tmp, "fx1");
    const out1 = join(tmp, "out1");
    buildTestFixtures(fx1);

    const sum1 = await runCatalogBuild({
      mode: "full",
      fixtures: fx1,
      out: out1,
      nowMs: Date.parse("2026-12-11T12:00:00Z"),
    });

    assert.equal(sum1.validation.ok, true);
    assert.equal(sum1.validation.titleCount, 10);
    assert.equal(sum1.deltaStats.fullUpserts, 10);
    assert.equal(sum1.deltaStats.scoreOnlyUpdates, 0);
    assert.ok(sum1.r2.episodeShards >= 1);
    assert.ok(sum1.r2.franchiseShards >= 1);

    // Anime main studios ride in the R2 directory only: not uploaded on their own, not in D1.
    assert.equal(
      readFileSync(join(out1, "r2", "anime-studios.json"), "utf8"),
      JSON.stringify({ "tv:3003": ["Kyoto Animation"], "tv:3004": ["Sunrise"] }),
    );
    // So do the non-adult anime ids whose AniList relations this build settled.
    assert.deepEqual(JSON.parse(readFileSync(join(out1, "r2", "franchise-checked.json"), "utf8")), [
      "tv:3003", "tv:3004",
    ]);
    const manifest1 = Object.keys(JSON.parse(readFileSync(join(out1, "r2-manifest.json"), "utf8")));
    assert.ok(!manifest1.includes("anime-studios.json") && !manifest1.includes("franchise-checked.json"));

    // Check D1 SQL safety: zero BEGIN/COMMIT statements
    const sql1 = readFileSync(sum1.chunkFiles[0], "utf8");
    assert.ok(!/\bBEGIN\b|\bCOMMIT\b/i.test(sql1), "D1 delta SQL must never contain BEGIN/COMMIT");

    // Inspect built SQLite snapshot directly
    const db = new DatabaseSync(sum1.outDbPath);
    const animeRow = db.prepare("SELECT * FROM titles WHERE id = 'tv:3003'").get();
    assert.equal(animeRow.is_anime, 1);
    assert.equal(animeRow.al_v, 120000); // max of S1 (120k) & S2 (95k), NOT 215k!
    assert.equal(animeRow.kids_safe, 1); // TV-PG (8 <= 12), no blocked tags (format-mismatch 5099 skipped!)

    const darkMecha = db.prepare("SELECT * FROM titles WHERE id = 'tv:3004'").get();
    assert.equal(darkMecha.kids_blocked, 1); // Spoiler Gore tag from AniList blocked kids!
    assert.equal(darkMecha.kids_safe, 0);

    const signalPeak = db.prepare("SELECT * FROM titles WHERE id = 'tv:2002'").get();
    assert.ok(signalPeak.ep_avg >= 830 && signalPeak.ep_avg <= 860);
    assert.ok(signalPeak.ep_consistency > 700);
    assert.ok(signalPeak.ep_trend > 100, `Expected positive ep_trend, got ${signalPeak.ep_trend}`);
    db.close();

    // Verify 1024-way shard key format (`000`..`3ff`)
    const sh = shardOf("tv:2002");
    assert.match(sh, /^[0-3][0-9a-f]{2}$/);
    const epShard = JSON.parse(readFileSync(join(out1, "r2/episodes", `${sh}.json`), "utf8"));
    assert.equal(epShard["tv:2002"].seasons.length, 2);
    // Neighbor shards are 4096-way (`000`..`fff`), read back by the same key the Worker uses
    const nbSh = shardOf("tv:2002", NEIGHBOR_SHARD_BITS);
    const nbShard = JSON.parse(readFileSync(join(out1, "r2/neighbors", `${nbSh}.json`), "utf8"));
    assert.ok(Array.isArray(nbShard["tv:2002"]));

    // Re-run with tiny 1-vote tick -> ZERO writes (hysteresis suppresses churn!)
    const fxTick = join(tmp, "fxTick");
    const outTick = join(tmp, "outTick");
    buildTestFixtures(fxTick, { imdbVotesBump: 1, imdbRatingBump: 0 });
    const sumTick = await runCatalogBuild({
      mode: "full",
      fixtures: fxTick,
      out: outTick,
      prevHashes: join(out1, "latest-hashes.json"),
      nowMs: Date.parse("2026-12-18T12:00:00Z"),
    });
    assert.equal(sumTick.deltaStats.fullUpserts, 0);
    assert.equal(sumTick.deltaStats.scoreOnlyUpdates, 0);
    assert.equal(sumTick.deltaStats.unchanged, 10);

    // Re-run with real IMDb rating bump on Godfather -> SCORE-ONLY UPDATE (zero child-table writes!)
    const fxBump = join(tmp, "fxBump");
    const outBump = join(tmp, "outBump");
    buildTestFixtures(fxBump, { imdbRatingBump: -1.0 });
    const sumBump = await runCatalogBuild({
      mode: "full",
      fixtures: fxBump,
      out: outBump,
      prevHashes: join(out1, "latest-hashes.json"),
      nowMs: Date.parse("2026-12-18T12:00:00Z"),
    });
    assert.equal(sumBump.deltaStats.fullUpserts, 0);
    assert.equal(sumBump.deltaStats.scoreOnlyUpdates, 1);
    const sqlBump = readFileSync(sumBump.chunkFiles[0], "utf8");
    assert.ok(!/DELETE FROM title_tags/i.test(sqlBump), "Score-only update must not rewrite child tables");
    assert.ok(/UPDATE titles SET/i.test(sqlBump));

    // Daily mode touching Godfather + AniList-blocked anime + AniList-tagged anime + collection movie:
    // MUST preserve IMDb ratings, AniList kids_blocked, AniList tags/subgenres, relations, AND emit 0 R2 shards!
    const fxDaily = join(tmp, "fxDaily");
    mkdirSync(fxDaily, { recursive: true });
    const tmdbAll = JSON.parse(readFileSync(join(fx1, "tmdb.json"), "utf8"));
    writeFileSync(join(fxDaily, "tmdb.json"), JSON.stringify({
      "movie:238": { ...tmdbAll["movie:238"], vote_average: 8.8 },
      "tv:3003": { ...tmdbAll["tv:3003"], vote_average: 8.5 },
      "tv:3004": { ...tmdbAll["tv:3004"], content_ratings: { results: [{ iso_3166_1: "US", rating: "TV-PG" }] } },
      "movie:1006": { ...tmdbAll["movie:1006"], vote_average: 8.0 },
    }));
    const outDaily = join(tmp, "outDaily");
    const sumDaily = await runCatalogBuild({
      mode: "daily",
      fixtures: fxDaily,
      out: outDaily,
      prevHashes: join(out1, "latest-hashes.json"),
      prevDb: sum1.outDbPath,
      nowMs: Date.parse("2026-12-12T12:00:00Z"),
    });
    assert.equal(sumDaily.deltaStats.deletes, 0, "Daily mode must NEVER emit DELETE statements");
    assert.equal(existsSync(join(outDaily, "r2", "anime-studios.json")), false, "Daily mode has no complete studio list to write");
    assert.equal(existsSync(join(outDaily, "r2", "franchise-checked.json")), false, "Daily mode settles no franchise");
    assert.equal(sumDaily.r2.episodeShards, 0, "Daily mode must NEVER overwrite R2 episode shards");
    assert.equal(sumDaily.r2.franchiseShards, 0, "Daily mode must NEVER overwrite R2 franchise shards");
    assert.equal(sumDaily.validation.titleCount, 10, "Daily mode must preserve all 10 existing titles");
    const dbDaily = new DatabaseSync(sumDaily.outDbPath);
    const gfDaily = dbDaily.prepare("SELECT imdb_r, imdb_v, tmdb_r FROM titles WHERE id = 'movie:238'").get();
    assert.equal(gfDaily.imdb_r, 920, "Daily mode must preserve existing IMDb rating");
    assert.equal(gfDaily.tmdb_r, 880, "Daily mode must apply new TMDB rating");
    const darkDaily = dbDaily.prepare("SELECT kids_blocked, kids_safe FROM titles WHERE id = 'tv:3004'").get();
    assert.equal(darkDaily.kids_blocked, 1, "Daily mode must preserve weekly AniList kids_blocked");
    assert.equal(darkDaily.kids_safe, 0, "Daily mode must keep kids_blocked anime out of kids_safe even if TMDB says TV-PG");
    const teaTags = dbDaily.prepare("SELECT tag FROM title_tags WHERE title_pk = ?").all(titlePk("tv", 3003)).map((r) => r.tag);
    assert.ok(teaTags.includes("sub:iyashikei"), "Daily mode must preserve AniList-derived sub:iyashikei");
    const teaRels = dbDaily.prepare("SELECT rel, to_pk FROM title_relations WHERE from_pk = ?").all(titlePk("tv", 3003));
    assert.ok(teaRels.some((r) => r.rel === "spin_off" && r.to_pk === titlePk("tv", 3004)), "Daily mode must preserve AniList relations");
    const smRels = dbDaily.prepare("SELECT rel, to_pk FROM title_relations WHERE from_pk = ?").all(titlePk("movie", 1006));
    assert.ok(smRels.some((r) => r.rel === "collection" && r.to_pk === titlePk("movie", 1007)), "Daily mode must preserve collection relations");
    dbDaily.close();

    // Full mode must carry forward Layer 2 drip fields (RT/Metacritic/awards/source_material) from prevDb!
    const dbLayer2 = new DatabaseSync(sum1.outDbPath);
    dbLayer2.prepare("UPDATE titles SET rt_critic=970, metacritic=1000, awards_mask=1, source_material='book' WHERE id='movie:238'").run();
    dbLayer2.close();
    const outFull2 = join(tmp, "outFull2");
    const sumFull2 = await runCatalogBuild({
      mode: "full",
      fixtures: fx1,
      out: outFull2,
      prevHashes: join(out1, "latest-hashes.json"),
      prevDb: sum1.outDbPath,
      nowMs: Date.parse("2026-12-19T12:00:00Z"),
    });
    const dbFull2 = new DatabaseSync(sumFull2.outDbPath);
    const gfL2 = dbFull2.prepare("SELECT rt_critic, metacritic, awards_mask, source_material FROM titles WHERE id = 'movie:238'").get();
    assert.equal(gfL2.rt_critic, 970);
    assert.equal(gfL2.metacritic, 1000);
    assert.equal(gfL2.awards_mask, 1);
    assert.equal(gfL2.source_material, "book");
    dbFull2.close();

    // Destructive full-mode delete guard: refusing >15% drop when allowDeletes=true,
    // and never deleting when --limit or --max-hydrate is set!
    const fxHalf = join(tmp, "fxHalf");
    mkdirSync(fxHalf, { recursive: true });
    writeFileSync(join(fxHalf, "tmdb.json"), JSON.stringify({ "movie:238": tmdbAll["movie:238"] }));
    await assert.rejects(
      () => runCatalogBuild({
        mode: "full",
        fixtures: fxHalf,
        out: join(tmp, "outRefused"),
        prevHashes: join(out1, "latest-hashes.json"),
      }),
      /Refusing destructive full-mode delete/
    );
    const sumLimited = await runCatalogBuild({
      mode: "full",
      fixtures: fxHalf,
      out: join(tmp, "outLimited"),
      prevHashes: join(out1, "latest-hashes.json"),
      prevDb: sum1.outDbPath,
      maxHydrate: 5,
    });
    assert.equal(sumLimited.deltaStats.deletes, 0, "maxHydrate partial backfill must emit 0 deletes");
    assert.equal(sumLimited.r2Updated, false, "Partial full run must NOT update R2 shards");
    assert.equal(sumLimited.r2.franchiseShards, 0, "Partial full run must write 0 R2 franchise shards");
    assert.equal(sumLimited.validation.titleCount, 10, "Partial full run snapshot must keep all 10 prior titles");

    // Verify a daily run AFTER a partial full run STILL preserves tv:3004 kids_blocked=1!
    const sumDailyAfterPartial = await runCatalogBuild({
      mode: "daily",
      fixtures: fxDaily,
      out: join(tmp, "outDailyAfterPartial"),
      prevHashes: join(tmp, "outLimited/latest-hashes.json"),
      prevDb: sumLimited.outDbPath,
      nowMs: Date.parse("2026-12-13T12:00:00Z"),
    });
    const dbAfterPartial = new DatabaseSync(sumDailyAfterPartial.outDbPath);
    const darkAfterPartial = dbAfterPartial.prepare("SELECT kids_blocked, kids_safe FROM titles WHERE id = 'tv:3004'").get();
    assert.equal(darkAfterPartial.kids_blocked, 1, "kids_blocked must survive partial full run + subsequent daily run");
    assert.equal(darkAfterPartial.kids_safe, 0);
    dbAfterPartial.close();
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("buildAnimeRollups: a collection relation to an AniList entry without an id leaves the title unresolved", () => {
  const node = (id, format, edges = []) => ({
    id, format, popularity: 1000, meanScore: 80, isAdult: false, genres: ["Action"], tags: [], studios: { nodes: [] },
    relations: { edges: edges.map(([relationType, target, type = "ANIME"]) => ({ relationType, node: { id: target, type } })) },
  });
  const fribb = new Map([1, 2, 3].map((n) => [n, { anilistId: n, media: "tv", imdbId: `tt600000${n}`, tmdbId: 600 + n, tvdbId: null, malId: null }]));
  const unresolved = (nodes) => buildAnimeRollups(nodes, fribb).byTmdb.get("tv:601").hasUnresolvedAnimeRelation;

  for (const rel of ["SEQUEL", "PREQUEL", "SIDE_STORY", "PARENT", "SPIN_OFF", "SUMMARY", "ALTERNATIVE"]) {
    assert.equal(unresolved([node(1, "TV", [[rel, 99]])]), true, `${rel} to an unmapped entry`);
    assert.equal(unresolved([node(1, "TV", [[rel, 2]]), node(2, "TV")]), false, `${rel} to a mapped entry`);
  }
  assert.equal(unresolved([node(1, "TV")]), false, "no relations");
  assert.equal(unresolved([node(1, "TV", [["CHARACTER", 99], ["ADAPTATION", 98, "MANGA"], ["SEQUEL", 97, "MANGA"]])]), false, "not a collection of anime");
  // A pure crossover of two shows is intentionally unlinked by the builder, so live AniList may still follow it -> unresolved.
  assert.equal(unresolved([node(1, "TV", [["PARENT", 2], ["PARENT", 3], ["SEQUEL", 99]]), node(2, "TV"), node(3, "TV")]), true, "a crossover stays unresolved");
  // A PARENT-only side-story film records its cross-group parent in parentRelations so buildCanonicalFranchises can verify it.
  const fribbWithFilm = new Map([...fribb, [4, { anilistId: 4, media: "movie", imdbId: "tt6000004", tmdbId: 604, tvdbId: null, malId: null }]]);
  const sideRoll = buildAnimeRollups([node(4, "MOVIE", [["PARENT", 2]]), node(2, "TV")], fribbWithFilm).byTmdb.get("movie:604");
  assert.equal(sideRoll.hasUnresolvedAnimeRelation, false);
  assert.equal(sideRoll.parentRelations.length, 1);
  assert.equal(sideRoll.parentRelations[0].targetTmdbId, 602);
});

test("buildCanonicalFranchises: a relation without a catalog title, or that made no franchise, is reported as unresolved", async () => {
  const mk = (n, imdbId = `tt610000${n}`) => ({
    pk: titlePk("tv", 610 + n), id: `tv:${610 + n}`, media: "tv", tmdb_id: 610 + n, imdb_id: imdbId, title: `Show ${n}`, year: 2020,
    release_date: `2020-0${n}-01`, poster_path: "/p.jpg", kids_blocked: 0, kids_safe: 1, unrated_kids_safe: 0, age_rating: 7,
    collection_id: null, relations: [],
  });
  const [missing, noImdb, a, b, alone, outside, listed, listed2, sideMissingParent, sideTvdbLockedParent] = [
    mk(1), mk(2, null), mk(3), mk(4), mk(5), mk(6), mk(7), mk(8), mk(9), mk(10),
  ];
  const all = [missing, noImdb, a, b, alone, outside, listed, listed2, sideMissingParent, sideTvdbLockedParent];
  const rel = (from, target, kind = "sequel") => ({
    fromPk: from.pk, relations: [],
    franchiseRelations: [{ rel: kind, targetMedia: "tv", targetTmdbId: typeof target === "number" ? target : target.tmdb_id, targetImdbId: null }],
  });
  const parentOnly = (from, target) => ({
    fromPk: from.pk, relations: [], franchiseRelations: [],
    parentRelations: [{ rel: "parent", targetMedia: "tv", targetTmdbId: typeof target === "number" ? target : target.tmdb_id, targetImdbId: null }],
  });
  const { unresolvedIds, franchiseByTitleBlobs } = await buildCanonicalFranchises({
    recordsByPk: new Map(all.map((r) => [r.pk, r])),
    recordsByImdb: new Map(all.filter((r) => r.imdb_id).map((r) => [r.imdb_id, r])),
    tvdbFranchises: [{
      listId: 70, collectionId: "tvdb:70", name: "Listed", isOfficial: true,
      entities: [listed, listed2].map((r) => ({ media: "tv", imdbId: r.imdb_id, name: r.title, releaseDate: r.release_date })),
    }],
    pendingAnimeRelations: [
      rel(missing, 99999), rel(alone, noImdb), rel(a, b), rel(b, a, "prequel"),
      rel(outside, listed), // its sequel is in a TVDB list this one isn't in
      parentOnly(sideMissingParent, 88888), // PARENT mapped to TMDB id absent from catalog
      parentOnly(sideTvdbLockedParent, listed), // PARENT in an official TVDB list that omits the side film
    ],
  });
  assert.deepEqual(
    [...unresolvedIds].sort(),
    [missing.id, alone.id, outside.id, sideMissingParent.id, sideTvdbLockedParent.id].sort(),
  );
  assert.ok(franchiseByTitleBlobs.has(a.id) && franchiseByTitleBlobs.has(b.id));
});

test("a full build leaves titles with an unresolved anime franchise out of franchise-checked.json", async () => {
  const tmp = mkdtempSync(join(tmpdir(), "vera-cat-checked-"));
  try {
    const fx = join(tmp, "fx");
    buildTestFixtures(fx);
    const edit = (name, change) => {
      const file = join(fx, name);
      const data = JSON.parse(readFileSync(file, "utf8"));
      change(data);
      writeFileSync(file, JSON.stringify(data));
    };
    // tv:3003's side story has an id but isn't in the catalog; tv:3004's sequel has no id at all.
    edit("fribb.json", (rows) => rows.push({ anilist_id: 5004, type: "TV", imdb_id: ["tt9000099"], themoviedb_id: { tv: 3999 } }));
    edit("anilist.json", (nodes) => {
      const edge = (relationType, id) => ({ relationType, node: { id, type: "ANIME", format: "TV" } });
      nodes.find((n) => n.id === 5001).relations.edges = [edge("SIDE_STORY", 5004)];
      nodes.find((n) => n.id === 5003).relations.edges = [edge("SEQUEL", 77777)];
      nodes.push({ ...nodes.find((n) => n.id === 5002), id: 5004, idMal: null });
    });
    // An anime AniList gave nothing for, and an adult film.
    edit("tmdb.json", (items) => {
      items["tv:3005"] = { ...items["tv:3003"], id: 3005, name: "Unmapped Anime", external_ids: { imdb_id: "tt9000095" } };
      items["movie:1001"].adult = true;
    });
    const out = join(tmp, "out");
    await runCatalogBuild({ mode: "full", fixtures: fx, out, nowMs: Date.parse("2026-12-11T12:00:00Z") });
    const db = new DatabaseSync(join(out, "catalog.sqlite"));
    const inCatalog = db.prepare("SELECT id FROM titles").all().map((r) => r.id);
    db.close();
    for (const id of ["tv:3003", "tv:3004", "tv:3005", "movie:1001"]) assert.ok(inCatalog.includes(id), `${id} is in the catalog`);
    assert.deepEqual(JSON.parse(readFileSync(join(out, "r2", "franchise-checked.json"), "utf8")), []);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("fetchAnilistMedia throws loudly on exhausted 429 retries and HTTP 200 GraphQL errors (fail-closed)", async () => {
  const res429 = async () => ({
    status: 429,
    ok: false,
    headers: { get: () => "0" },
  });
  await assert.rejects(
    () => fetchAnilistMedia({ maxPages: 1, delayMs: 0, minRetryDelayMs: 1, fetchFn: async () => ({ status: 429, ok: false, headers: { get: () => "0.001" } }) }),
    /AniList exhausted retries/
  );
  // Also test HTTP 200 with GraphQL errors array
  await assert.rejects(
    () => fetchAnilistMedia({
      maxPages: 1,
      delayMs: 0,
      fetchFn: async () => ({
        status: 200,
        ok: true,
        headers: { get: () => null },
        async json() { return { data: null, errors: [{ message: "Internal GraphQL timeout" }] }; },
      }),
    }),
    /AniList GraphQL error/
  );
  await assert.rejects(
    () => fetchAnilistMedia({
      maxPages: 1,
      delayMs: 0,
      requireComplete: true,
      fetchFn: async () => ({
        status: 200,
        ok: true,
        headers: { get: () => null },
        async json() {
          return {
            data: {
              Page: {
                pageInfo: { hasNextPage: true, currentPage: 1 },
                media: [{ id: 1, popularity: 5000 }],
              },
            },
          };
        },
      }),
    }),
    /AniList crawl hit maxPages/
  );
  void res429;
});

test("createTmdbClient retries thrown network errors before succeeding", async () => {
  let calls = 0;
  const client = createTmdbClient("test-key", {
    minDelayMs: 0,
    fetchFn: async () => {
      calls++;
      if (calls === 1) throw new Error("ECONNRESET");
      return { status: 200, ok: true, headers: { get: () => null }, async json() { return { id: 550 }; } };
    },
  });
  const got = await client.get("movie/550");
  assert.equal(got.id, 550);
  assert.equal(calls, 2);
});

test("generateDeltaSql retain-ratio guard counts retained prior titles (not compensated by new titles)", () => {
  const prevHashes = {
    titles: Object.fromEntries(Array.from({ length: 10 }, (_, i) => [String(i + 1), { m: "a", s: "b" }])),
  };
  // Only 6 of 10 prior titles kept + 4 brand new titles (total still 10, but 40% prior loss!)
  const records = [1, 2, 3, 4, 5, 6, 101, 102, 103, 104].map((pk) => ({
    pk, id: `movie:${pk}`, media: "movie", tmdb_id: pk, title: `T${pk}`,
    genre_ids: "[]", kw_ids: "[]", tags_text: "", creators_json: "[]",
    meta_hash: "a", score_hash: "b", updated_at: 1, tags: [], people: [], relations: [],
  }));
  assert.throws(
    () => generateDeltaSql({ records, prevHashes, mode: "full", allowDeletes: true, minRetainRatio: 0.85, catalogVersion: "v2", builtAt: 2 }),
    /retained 6 of 10 prior titles/
  );
});

test("aggregateEpisodeStats handles tiny/empty series cleanly", () => {
  const empty = aggregateEpisodeStats([]);
  assert.equal(empty.epAvg, null);
  assert.equal(empty.epConsistency, null);
  assert.equal(empty.epTrend, null);
  assert.equal(titlePk("movie", 550), 1100);
  assert.equal(titlePk("tv", 550), 1101);
});

test("CatalogNeighborSpec Lean 4 parity: featureSim, neighborScore, self-exclusion, deterministic order, kids/maxAge filter, and Wikidata awards/sourceMaterial", async () => {
  // 1. featureSim symmetry, bounds, zero-dot, monotonicity
  assert.equal(featureSim(0, 100, 200), 0);
  assert.equal(featureSim(150, 100, 200), 1000);
  assert.equal(featureSim(80, 120, 240), featureSim(80, 240, 120));
  assert.ok(featureSim(40, 120, 240) <= featureSim(80, 120, 240));

  // 2. neighborScore bounded <= 1000 and monotone
  assert.ok(neighborScore(1000, 1000, 1000, 1000, 1000) <= 1000);
  assert.ok(neighborScore(300, 500, 500, 500, 700) <= neighborScore(600, 500, 500, 500, 700));
  assert.ok(neighborScore(500, 500, 500, 500, 400) <= neighborScore(500, 500, 500, 500, 900));

  // 3. buildNeighborGraph: self-exclusion, cross-DB feature matching, deterministic tie-breaks, why labels
  const gSciFi = encodeGenreMask([878, 53]);
  const gKids = encodeGenreMask([10751, 35]);
  assert.deepEqual(decodeGenreMask(gSciFi).sort((a, b) => a - b), [53, 878]);
  const recs = [
    {
      pk: 200, id: "movie:100", imdb_id: "tt0000100", media: "movie", tmdb_id: 100, title: "Inception-Like",
      year: 2010, poster_path: "/a.jpg", lang: "en", genre_mask: gSciFi, score: 910, score_conf: 900,
      is_anime: 0, kids_safe: 0, kids_blocked: 1, unrated_kids_safe: 0, age_rating: 13, collection_id: null,
      tags: [{ tag: "sub:heist" }, { tag: "sub:psychological" }, { tag: "kw:12565" }],
      people: [{ person_id: "p:525", name: "Christopher Nolan", role: "director", ord: 0 }],
      relations: [],
    },
    {
      pk: 202, id: "movie:101", imdb_id: "tt0000101", media: "movie", tmdb_id: 101, title: "Nolan Twin",
      year: 2014, poster_path: "/b.jpg", lang: "en", genre_mask: gSciFi, score: 890, score_conf: 850,
      is_anime: 0, kids_safe: 0, kids_blocked: 1, unrated_kids_safe: 0, age_rating: 13, collection_id: null,
      tags: [{ tag: "sub:heist" }, { tag: "sub:psychological" }, { tag: "kw:12565" }],
      people: [{ person_id: "p:525", name: "Christopher Nolan", role: "director", ord: 0 }],
      relations: [],
    },
    {
      pk: 204, id: "movie:102", imdb_id: "tt0000102", media: "movie", tmdb_id: 102, title: "Kid Comedy",
      year: 2020, poster_path: "/c.jpg", lang: "en", genre_mask: gKids, score: 780, score_conf: 600,
      is_anime: 0, kids_safe: 1, kids_blocked: 0, unrated_kids_safe: 1, age_rating: 8, collection_id: null,
      tags: [{ tag: "sub:cozy" }],
      people: [],
      relations: [],
    },
  ];
  const graph = buildNeighborGraph(recs);
  const nb100 = graph.get("movie:100") || [];
  assert.equal(nb100.length, 1);
  assert.equal(nb100[0].id, "movie:101", "slim R2 neighbor entry stores catalog id + pk");
  assert.equal(nb100[0].pk, 202);
  assert.equal(nb100[0].posterPath, undefined, "slim R2 neighbor entry must not bloat shards with D1 metadata");
  assert.ok(!nb100.some((n) => n.id === "movie:100"), "seed must never appear in its own neighbors");
  assert.ok(nb100[0].why.some((w) => w.includes("Christopher Nolan")), "director match must appear in why");

  // 4. Fail-closed kids/maxAge audience filtering on neighbors (rejects negative & empty-string ageRating too)
  const mixed = [
    { catalogId: "movie:101", kidsBlocked: true, kidsSafe: false, unratedKidsSafe: false, ageRating: 13 },
    { catalogId: "movie:102", kidsBlocked: false, kidsSafe: true, unratedKidsSafe: true, ageRating: 8 },
    { catalogId: "movie:103", kidsBlocked: false, kidsSafe: false, unratedKidsSafe: false, ageRating: null },
    { catalogId: "movie:104", kidsBlocked: false, kidsSafe: true, unratedKidsSafe: true, ageRating: null },
    { catalogId: "movie:105", kidsBlocked: false, kidsSafe: false, unratedKidsSafe: false, ageRating: "" },
    { catalogId: "movie:106", kidsBlocked: false, kidsSafe: false, unratedKidsSafe: false, ageRating: -1 },
  ];
  assert.deepEqual(filterNeighborsForAudience(mixed, { kidsSafe: true }).map((x) => x.catalogId), ["movie:102", "movie:104"]);
  assert.deepEqual(filterNeighborsForAudience(mixed, { maxAge: 7 }).map((x) => x.catalogId), ["movie:104"]);
  assert.deepEqual(filterNeighborsForAudience(mixed, { maxAge: 10 }).map((x) => x.catalogId), ["movie:102", "movie:104"]);
  for (const bad of [-1, 7.5, Number.NaN, "7"]) {
    assert.deepEqual(filterNeighborsForAudience(mixed, { maxAge: bad, kidsSafe: false }), [], `invalid maxAge ${bad} fails closed`);
  }
  assert.deepEqual(filterNeighborsForAudience([{ catalogId: "x", kidsBlocked: false, ageRating: -3, unratedKidsSafe: false }], { maxAge: 13 }), []);

  // 5. Wikidata awards fixture + decodeAwardsMask + inferSourceMaterial
  const wdTmp = mkdtempSync(join(tmpdir(), "vera-wd-"));
  try {
    const wdPath = join(wdTmp, "wikidata.json");
    writeFileSync(wdPath, JSON.stringify({
      awards: { tt0068646: ["oscar_winner", "golden_globe"] },
      sources: { tt0068646: "book" },
    }));
    const wd = await loadWikidataEnrichment({ fixturePath: wdPath });
    const mask = encodeAwardsMask([...wd.awardsByImdb.get("tt0068646")]);
    assert.deepEqual(decodeAwardsMask(mask).sort(), ["golden_globe", "oscar_winner"]);
    assert.equal(inferSourceMaterial({ anilistSource: "MANGA" }), "manga");
    assert.equal(inferSourceMaterial({ tmdbKeywordIds: [41645] }), "video_game");
    assert.equal(inferSourceMaterial({ tmdbKeywordIds: [818] }), "book");
    assert.equal(inferSourceMaterial({ tmdbKeywordIds: [18712] }), "comic");
    assert.equal(inferSourceMaterial({ tmdbKeywordIds: [818, 13141] }), "manga", "manga outranks a generic book keyword");
    assert.equal(inferSourceMaterial({ wikidataSource: wd.sourceByImdb.get("tt0068646") }), "book");
    assert.equal(inferSourceMaterial({ wikidataSource: "bogus_value" }), null);
    assert.equal(inferSourceMaterial({ tmdbKeywordIds: [818], prevSource: "manga" }), "book", "fresh evidence wins without preferPrev");
    assert.equal(inferSourceMaterial({ tmdbKeywordIds: [818], prevSource: "manga", preferPrev: true }), "manga");
    assert.equal(inferSourceMaterial({ anilistSource: "ORIGINAL", prevSource: "manga", preferPrev: true }), "original", "a fresh AniList source still wins");
    assert.equal(inferSourceMaterial({ tmdbKeywordIds: [818], prevSource: "bogus", preferPrev: true }), "book");
    // The daily assembler keeps AniList's answer when the run has no AniList record for the title.
    const daily = (isDaily, anime = null) => assembleCatalogRecord({
      tmdb: { media: "tv", tmdbId: 7101, title: "Daily Anime", origTitle: "Daily Anime", year: 2019, genreIds: [16],
        keywords: [{ id: 818, name: "based on novel or book" }], people: [], tmdbR: 8, tmdbV: 900, tmdbPop: 10, isAnime: true },
      anime,
      prevRow: { anilist_id: 7101, is_anime: 1, source_material: "manga", awards_mask: 0 },
      isDaily,
      nowMs: 1,
    }).rec.source_material;
    assert.equal(daily(true), "manga");
    assert.equal(daily(true, { anilistId: 7101, source: "LIGHT_NOVEL", genres: [], visibleTags: [] }), "book");
    assert.equal(daily(false), "book", "a full run recomputes from fresh evidence");
  } finally {
    rmSync(wdTmp, { recursive: true, force: true });
  }
});

test("neighbor graph at catalog scale (54k titles) keeps every R2 shard under half of MAX_SHARD_BYTES", () => {
  const N = 54000;
  let seed = 42;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
  const zipf = (n) => Math.floor(n * Math.pow(rnd(), 2.2));
  const G = [28, 12, 16, 35, 80, 99, 18, 10751, 14, 36, 27, 10402, 9648, 10749, 878, 53, 10752, 37];
  const recs = [];
  for (let i = 0; i < N; i++) {
    const media = rnd() < 0.6 ? "movie" : "tv";
    const tmdb = 1000 + i;
    const tags = [];
    const nt = 6 + Math.floor(rnd() * 10);
    for (let k = 0; k < nt; k++) tags.push({ tag: rnd() < 0.3 ? `sub:sub-${zipf(120)}` : `kw:${zipf(20000)}` });
    const people = [{ personId: `p:${zipf(15000) + 1}`, role: media === "movie" ? "director" : "creator", name: "Firstname Lastname-Longer" }];
    for (let k = 0; k < 3; k++) people.push({ personId: `p:${100000 + zipf(40000)}`, role: "cast", ord: k, name: "Actor Fullname" });
    people.push({ personId: `c:${zipf(3000)}`, role: "company", name: "Studio Name Pictures International" });
    const g = [];
    for (let k = 0; k < 1 + Math.floor(rnd() * 3); k++) g.push(G[zipf(G.length)]);
    recs.push({
      pk: titlePk(media, tmdb), id: `${media}:${tmdb}`, media, is_anime: rnd() < 0.08,
      year: 1950 + Math.floor(rnd() * 76), genre_mask: encodeGenreMask(g), score: Math.floor(rnd() * 1000),
      tags, people, relations: [], collection_id: rnd() < 0.1 ? zipf(3000) : null,
    });
  }
  const graph = buildNeighborGraph(recs);
  const shards = new Map();
  for (const [k, v] of graph) {
    const s = shardOf(k, NEIGHBOR_SHARD_BITS);
    if (!shards.has(s)) shards.set(s, {});
    shards.get(s)[k] = v;
  }
  let max = 0;
  for (const o of shards.values()) max = Math.max(max, Buffer.byteLength(JSON.stringify(o)));
  assert.equal(shards.size, 4096);
  assert.ok(max <= MAX_SHARD_BYTES / 2, `largest neighbor shard ${max} B exceeds ${MAX_SHARD_BYTES / 2} B`);
});

test("neighbor graph reads records exactly as assembleCatalogRecord emits them (personId, plain AniList tags)", () => {
  const mk = (tmdbId, title, extra = {}) => assembleCatalogRecord({
    tmdb: {
      media: "tv", tmdbId, title, origTitle: title, year: 2020, genreIds: [16, 10765], keywords: [],
      people: [
        { personId: "p:9001", name: "Shared Creator", role: "creator", ord: 0 },
        { personId: `p:${tmdbId}`, name: `Own Lead ${tmdbId}`, role: "cast", ord: 0 },
      ],
      tmdbR: 8, tmdbV: 900, tmdbPop: 20, isAnime: true, ...extra,
    },
    anime: { anilistId: tmdbId, alR: 80, alV: 5000, genres: ["Drama"], visibleTags: [{ name: "Iyashikei", rank: 90 }] },
    nowMs: 1,
  }).rec;
  const recs = [mk(5001, "Slow Life A"), mk(5002, "Slow Life B")];
  for (let i = 0; i < 60; i++) recs.push(mk(6000 + i, `Filler ${i}`, { people: [{ personId: `p:x${i}`, name: "Other", role: "creator", ord: 0 }] }));
  assert.ok(recs[0].people.every((p) => p.personId && !("person_id" in p)), "fixture must use the builder's real shape");
  assert.ok(recs[0].tags.some((t) => t.source === "anilist" && !t.tag.includes(":")));
  const graph = buildNeighborGraph(recs);
  const a = graph.get(recs[0].id) || [];
  const hit = a.find((n) => n.pk === recs[1].pk);
  assert.ok(hit, "titles sharing a creator and an AniList theme must be neighbors");
  assert.ok(hit.why.includes("Creator: Shared Creator"), `creator feature lost: ${JSON.stringify(hit.why)}`);
  assert.equal(featureTagOf({ tag: "iyashikei", source: "anilist" }), "al:iyashikei");
  assert.equal(featureTagOf({ tag: "drama", source: "tvmaze" }), "");
  assert.equal(featureTagOf({ tag: "sub:heist", source: "compiled" }), "sub:heist");
});

test("an explicit relation keeps a sequel that shares nothing else (CatalogNeighborSpec.relationSim)", () => {
  assert.equal(relationSim(true, 24), MIN_NEIGHBOR_SIM);
  assert.equal(relationSim(true, 700), 700);
  assert.equal(relationSim(false, 24), 24);
  const seed = { pk: titlePk("movie", 8101), id: "movie:8101", media: "movie", is_anime: false, year: 1990,
    genre_mask: encodeGenreMask([28]), score: 50, tags: [], people: [], collection_id: null,
    relations: [{ toPk: titlePk("tv", 8102), rel: "sequel" }] };
  const sequel = { pk: titlePk("tv", 8102), id: "tv:8102", media: "tv", is_anime: true, year: 2025,
    genre_mask: encodeGenreMask([10749]), score: 10, tags: [], people: [], collection_id: null, relations: [] };
  // Without the floor this pair scores (6*150 + 6*250 + 6*10) / 100 = 24, under MIN_NEIGHBOR_SIM.
  assert.ok(neighborScore(0, 0, 150, 250, 10) < MIN_NEIGHBOR_SIM);
  const got = buildNeighborGraph([seed, sequel]).get(seed.id) || [];
  assert.deepEqual(got.map((n) => [n.pk, n.sim, n.rel]), [[sequel.pk, MIN_NEIGHBOR_SIM, "sequel"]]);
});

test("awards/source-only changes become column UPDATEs (even against Layer 1 hashes) and respect the D1 write budget", () => {
  const mk = (tmdbId, extra = {}) => assembleCatalogRecord({
    tmdb: {
      media: "movie", tmdbId, title: `Film ${tmdbId}`, origTitle: `Film ${tmdbId}`, year: 2001, genreIds: [18],
      keywords: [{ id: 818, name: "based on novel or book" }],
      people: [{ personId: "p:7", name: "Some Director", role: "director", ord: 0 }],
      tmdbR: 7.5, tmdbV: 5000, tmdbPop: 30, ...extra,
    },
    nowMs: 1,
  }).rec;
  const DB = createD1Mock(":memory:");
  try {
    // Layer 1 state: no enrichment, hashes saved without `c`.
    const v1 = [mk(1), mk(2), mk(3)].map((r) => {
      Object.assign(r, { awards_mask: 0, source_material: null });
      return stampRecordHashes(r);
    });
    const seed = generateDeltaSql({ records: v1, catalogVersion: "v1", builtAt: 1 });
    for (const c of seed.chunks) DB.execSql(c);
    const layer1Hashes = { titles: Object.fromEntries(v1.map((r) => [String(r.pk), { m: r.meta_hash, s: r.score_hash }])) };
    const tagRows = () => DB.db.prepare("SELECT COUNT(*) AS c FROM title_tags").get().c;
    const tagsBefore = tagRows();
    assert.ok(tagsBefore > 0);

    // Layer 2: titles 1 and 2 gain a source/award only; title 3 changes its core (title text).
    const prevEnrich = { awards_mask: 0, source_material: null };
    const v2 = [mk(1), mk(2), mk(3, { title: "Film 3 (Restored)" })].map((r) => stampRecordHashes(r, prevEnrich));
    v2[0].source_material = "book"; v2[1].awards_mask = 4;
    for (const r of v2.slice(0, 2)) stampRecordHashes(r, prevEnrich);
    assert.notEqual(v2[0].meta_hash, layer1Hashes.titles[String(v2[0].pk)].m);
    const d = generateDeltaSql({ records: v2, prevHashes: layer1Hashes, catalogVersion: "v2", builtAt: 2 });
    assert.equal(d.stats.fullUpserts, 1, "only the core change is a full upsert");
    assert.equal(d.stats.scoreOnlyUpdates, 2, "awards/source-only titles are column updates");
    assert.ok(!d.statements.some((x) => /DELETE FROM title_tags WHERE title_pk IN \([^)]*\b(2|4)\b/.test(x)));
    for (const c of d.chunks) DB.execSql(c);
    const row = DB.db.prepare("SELECT source_material, meta_hash FROM titles WHERE pk = ?").get(v2[0].pk);
    assert.equal(row.source_material, "book");
    assert.equal(row.meta_hash, v2[0].meta_hash);
    assert.equal(DB.db.prepare("SELECT awards_mask FROM titles WHERE pk = ?").get(v2[1].pk).awards_mask, 4);
    assert.equal(tagRows(), tagsBefore, "child rows untouched");
    assert.equal(d.nextHashes.titles[String(v2[0].pk)].c, v2[0].core_hash);

    // Steady state uses the saved core hash: a later award is a column update without prev-row help.
    const v3 = v2.map((r) => ({ ...r }));
    v3[0].awards_mask = 1;
    for (const r of v3) stampRecordHashes(r);
    const d3 = generateDeltaSql({ records: v3, prevHashes: d.nextHashes, catalogVersion: "v3", builtAt: 3 });
    assert.equal(d3.stats.fullUpserts, 0);
    assert.equal(d3.stats.scoreOnlyUpdates, 1);

    // Budget: room for one column update only. The other is deferred, keeps its applied hash plus `c`,
    // and the next run (no prev-row help) still treats it as a column update.
    const META = 4 * D1_ROW_COST.meta;
    const ONE_COLUMN = META + D1_ROW_COST.titleColumn; // room for one column update, not two
    const v4 = v2.map((r) => ({ ...r }));
    v4[0].awards_mask = 2; v4[1].source_material = "comic";
    for (const r of v4) stampRecordHashes(r);
    const tight = generateDeltaSql({ records: v4, prevHashes: d.nextHashes, catalogVersion: "v4", builtAt: 4, maxRowsWritten: ONE_COLUMN });
    assert.equal(tight.stats.scoreOnlyUpdates, 1);
    assert.equal(tight.stats.deferred, 1);
    const deferredPk = String(v4[1].pk);
    assert.equal(tight.nextHashes.titles[deferredPk].m, d.nextHashes.titles[deferredPk].m, "deferred title keeps its applied hash");
    const after = generateDeltaSql({ records: v4, prevHashes: tight.nextHashes, catalogVersion: "v5", builtAt: 5 });
    assert.equal(after.stats.fullUpserts, 0);
    assert.equal(after.stats.scoreOnlyUpdates, 1, "the deferred title is applied next run as a column update");
    // Deferred during the Layer 1 -> 2 switch: the next run's previous row already carries the new values
    // (the local snapshot is rebuilt from every record), so only the saved `c` can still prove core-unchanged.
    const tightL1 = generateDeltaSql({ records: v2.slice(0, 2), prevHashes: layer1Hashes, catalogVersion: "v7", builtAt: 7, maxRowsWritten: ONE_COLUMN });
    assert.equal(tightL1.stats.deferred, 1);
    const v5 = v2.slice(0, 2).map((r) => stampRecordHashes({ ...r }, { awards_mask: r.awards_mask, source_material: r.source_material }));
    const afterL1 = generateDeltaSql({ records: v5, prevHashes: tightL1.nextHashes, catalogVersion: "v8", builtAt: 8 });
    assert.equal(afterL1.stats.fullUpserts, 0, "a deferred Layer 1 title must not fall back to a full upsert");
    // A full upsert that does not fit is deferred whole, never half-written.
    const newOnly = generateDeltaSql({ records: [mk(9)].map((r) => stampRecordHashes(r)), prevHashes: d.nextHashes, catalogVersion: "v6", builtAt: 6, maxRowsWritten: META + 5 });
    assert.equal(newOnly.stats.fullUpserts, 0);
    assert.equal(newOnly.stats.deferred, 1);
    assert.ok(!("" + titlePk("movie", 9) in newOnly.nextHashes.titles));
    assert.ok(!newOnly.statements.some((x) => x.startsWith("INSERT INTO titles")));
    assert.deepEqual(newOnly.nextHashes.pending, [titlePk("movie", 9)], "a deferred title joins the pending queue");
    assert.deepEqual(newOnly.deferredPks, [titlePk("movie", 9)]);
    // The queue survives runs that do not see the title (unless it was deleted) and empties once applied.
    const carried = generateDeltaSql({ records: v4, prevHashes: newOnly.nextHashes, catalogVersion: "v9", builtAt: 9 });
    assert.deepEqual(carried.nextHashes.pending, [titlePk("movie", 9)]);
    const drained = generateDeltaSql({ records: [mk(9)].map((r) => stampRecordHashes(r)), prevHashes: newOnly.nextHashes, catalogVersion: "v10", builtAt: 10 });
    assert.equal(drained.stats.fullUpserts, 1);
    assert.deepEqual(drained.nextHashes.pending, []);
  } finally {
    DB.close();
  }
});

test("the D1 write estimate counts both sides of a replacement, indexes and FTS (never under SQLite's own count)", () => {
  // The reviewer's case: titles with 15 tags and 5 people each, all replaced. The old estimate (14 + 2/tag +
  // 3/person, inserts only) reported ~80k for a run that writes well over D1's 100k/day.
  const tags = (n, v) => Array.from({ length: 15 }, (_, i) => ({ tag: `t${n}-${v}-${i}`, source: "tmdb", weight: 100 }));
  const people = (n, v) => Array.from({ length: 5 }, (_, i) => ({ personId: `p:${n}-${v}-${i}`, name: `P ${i}`, role: "cast", ord: i }));
  const mk = (n, v) => stampRecordHashes(assembleCatalogRecord({
    tmdb: { media: "movie", tmdbId: n, title: `Film ${n} v${v}`, origTitle: `Film ${n}`, year: 2001, genreIds: [18],
      tmdbR: 7.5, tmdbV: 5000, tmdbPop: 30 },
    nowMs: v,
  }).rec);
  const withKids = (r, v) => { r.tags = tags(r.pk, v); r.people = people(r.pk, v); return stampRecordHashes(r); };
  const DB = createD1Mock(":memory:");
  try {
    const v1 = Array.from({ length: 50 }, (_, i) => withKids(mk(100 + i, 1), 1));
    const seed = generateDeltaSql({ records: v1, catalogVersion: "s1", builtAt: 1 });
    for (const c of seed.chunks) DB.execSql(c);
    const hashes = seed.nextHashes;
    const v2 = Array.from({ length: 50 }, (_, i) => withKids(mk(100 + i, 2), 2));
    const counts = (pk) => ({
      tags: DB.db.prepare("SELECT COUNT(*) AS c FROM title_tags WHERE title_pk = ?").get(pk).c,
      people: DB.db.prepare("SELECT COUNT(*) AS c FROM title_people WHERE title_pk = ?").get(pk).c,
      relations: 0, inRelations: 0,
    });
    const d = generateDeltaSql({ records: v2, prevHashes: hashes, catalogVersion: "s2", builtAt: 2, prevChildRows: counts });
    assert.equal(d.stats.fullUpserts, 50);
    // Per title: the row and its 17 indexes rewritten plus FTS, then 15 tags and 5 people removed AND inserted.
    const perTitle = D1_ROW_COST.titleWrite + 2 * (15 * D1_ROW_COST.tag + 5 * D1_ROW_COST.person);
    assert.equal(d.stats.estimatedRowsWritten, 50 * perTitle + 4 * D1_ROW_COST.meta);
    assert.ok(perTitle >= 180, `per-title estimate ${perTitle} must cover both sides of the replacement`);
    // SQLite's own change count (rows only, no index entries) is a floor the estimate must never be under.
    const before = DB.db.prepare("SELECT total_changes() AS c").get().c;
    for (const c of d.chunks) DB.execSql(c);
    const rowsChanged = DB.db.prepare("SELECT total_changes() AS c").get().c - before;
    assert.ok(rowsChanged >= 50 * (1 + 2 * 20), `sanity: ${rowsChanged} rows changed`);
    assert.ok(d.stats.estimatedRowsWritten >= 2 * rowsChanged, `estimate ${d.stats.estimatedRowsWritten} vs ${rowsChanged} rows`);
    // At the 80k default this shape fits ~440 titles per run, not ~1,000.
    const many = Array.from({ length: 1000 }, (_, i) => ({ ...v2[i % 50], pk: titlePk("movie", 100 + i) }));
    const prevMany = { titles: Object.fromEntries(many.map((r) => [String(r.pk), { m: "old", s: "old" }])) };
    const big = generateDeltaSql({ records: many, prevHashes: prevMany, catalogVersion: "s3", builtAt: 3, maxRowsWritten: 80000,
      prevChildRows: () => ({ tags: 15, people: 5, relations: 0, inRelations: 0 }) });
    assert.ok(big.stats.estimatedRowsWritten <= 80000);
    assert.equal(big.stats.fullUpserts, Math.floor((80000 - 4 * D1_ROW_COST.meta) / perTitle));
    assert.equal(big.stats.deferred, 1000 - big.stats.fullUpserts);
    // Without a previous snapshot, an existing title is assumed to lose as many child rows as it gains.
    const blind = generateDeltaSql({ records: v2.slice(0, 1), prevHashes: hashes, catalogVersion: "s4", builtAt: 4 });
    assert.equal(blind.stats.estimatedRowsWritten, perTitle + 4 * D1_ROW_COST.meta);
  } finally {
    DB.close();
  }
});

test("audience changes (kids block, age) are never deferred by the D1 write budget", () => {
  const mk = (n, extra = {}) => stampRecordHashes(Object.assign(assembleCatalogRecord({
    tmdb: { media: "movie", tmdbId: n, title: `Film ${n}`, origTitle: `Film ${n}`, year: 2001, genreIds: [18],
      tmdbR: 7.5, tmdbV: 5000, tmdbPop: 30 },
    nowMs: 1,
  }).rec, extra));
  const v1 = [mk(1), mk(2), mk(3)];
  const applied = Object.fromEntries(v1.map((r) => [r.pk, { ...r }]));
  const hashes = generateDeltaSql({ records: v1, catalogVersion: "a1", builtAt: 1 }).nextHashes;
  // Title 1 becomes kids-blocked, title 2 gets an older age rating, title 3 only a new overview.
  const v2 = [
    mk(1, { kids_blocked: 1, kids_safe: 0 }),
    mk(2, { age_rating: 16, kids_safe: 0 }),
    mk(3, { overview: "New text" }),
  ];
  for (const r of v2) r.prev_audience = audienceSig(applied[r.pk]);
  assert.notEqual(v2[0].prev_audience, audienceSig(v2[0]));
  assert.equal(v2[2].prev_audience, audienceSig(v2[2]));
  const d = generateDeltaSql({ records: v2, prevHashes: hashes, catalogVersion: "a2", builtAt: 2, maxRowsWritten: 10,
    prevChildRows: () => ({ tags: 0, people: 0, relations: 0, inRelations: 0 }) });
  assert.equal(d.stats.audienceChanges, 2);
  assert.equal(d.stats.fullUpserts, 2, "both audience changes are written although over budget");
  assert.deepEqual(d.deferredPks, [v2[2].pk], "only the plain text change waits");
  assert.ok(d.statements.some((x) => x.startsWith("INSERT INTO titles") && x.includes(`(${v2[0].pk},`)));
  assert.equal(d.nextHashes.titles[String(v2[0].pk)].m, v2[0].meta_hash);
  assert.equal(d.nextHashes.titles[String(v2[2].pk)].m, hashes.titles[String(v2[2].pk)].m);
});

test("a title that stops being a Hidden gem is never deferred by the D1 write budget", () => {
  const mk = (n, extra = {}) => stampRecordHashes(Object.assign(assembleCatalogRecord({
    tmdb: { media: "movie", tmdbId: n, title: `Film ${n}`, origTitle: `Film ${n}`, year: 2001, genreIds: [18],
      tmdbR: 7.5, tmdbV: 5000, tmdbPop: 30 },
    nowMs: 1,
  }).rec, extra));
  const v1 = [mk(1, { gem_score: 820 }), mk(2, { gem_score: 800 }), mk(3, { gem_score: 0 })];
  const hashes = generateDeltaSql({ records: v1, catalogVersion: "g1", builtAt: 1 }).nextHashes;
  // Title 1 loses its gem score, title 2 keeps a (changed) one, title 3 was never a gem and gets new text.
  const v2 = [mk(1, { gem_score: 0 }), mk(2, { gem_score: 790 }), mk(3, { gem_score: 0, overview: "New text" })];
  v2.forEach((r, i) => { r.prev_gem_listed = Number(v1[i].gem_score) > 0; r.prev_audience = audienceSig(v1[i]); });
  const d = generateDeltaSql({ records: v2, prevHashes: hashes, catalogVersion: "g2", builtAt: 2, maxRowsWritten: 10,
    prevChildRows: () => ({ tags: 0, people: 0, relations: 0, inRelations: 0 }) });
  assert.equal(d.stats.gemDrops, 1);
  assert.equal(d.stats.audienceChanges, 0);
  assert.ok(!d.deferredPks.includes(v2[0].pk), "the gem drop is written although over budget");
  assert.ok(d.deferredPks.includes(v2[1].pk) && d.deferredPks.includes(v2[2].pk), "the rest waits");
  const written = d.statements.filter((x) => x.includes(String(v2[0].pk)));
  assert.ok(written.length > 0, "a statement rewrites the dropped gem's row");
});

test("a gem going on or off the list always changes the score hash; small moves inside it don't", () => {
  const mk = (gem) => stampRecordHashes(Object.assign(assembleCatalogRecord({
    tmdb: { media: "tv", tmdbId: 9, title: "Show 9", origTitle: "Show 9", year: 2024, genreIds: [16],
      tmdbR: 7.5, tmdbV: 900, tmdbPop: 30 },
    nowMs: 1,
  }).rec, { gem_score: gem }));
  // (REV 175: a show D1 listed with gem 1 stayed listed after the rebuild gave it 0)
  for (const [a, b] of [[1, 0], [2, 0], [0, 1], [0, 2], [3, 0]]) {
    assert.notEqual(mk(a).score_hash, mk(b).score_hash, `${a} -> ${b}`);
  }
  for (const [a, b] of [[1, 2], [1, 4], [3, 5], [0, 0], [601, 602]]) {
    assert.equal(mk(a).score_hash, mk(b).score_hash, `${a} -> ${b} stays inside the step`);
  }
  // and the delta writes the row that leaves the list
  const v1 = [mk(1)];
  const hashes = generateDeltaSql({ records: v1, catalogVersion: "q1", builtAt: 1 }).nextHashes;
  const v2 = [mk(0)];
  v2[0].prev_gem_listed = true;
  const d = generateDeltaSql({ records: v2, prevHashes: hashes, catalogVersion: "q2", builtAt: 2 });
  assert.equal(d.stats.gemDrops, 1);
  assert.ok(d.statements.some((x) => x.includes(String(v2[0].pk)) && /gem_score/.test(x)), "the row's gem_score is rewritten");
  // a hash saved before REV 175 rounded D1's gem 1 down to 0: the same hash as this build's 0, still written
  const legacy = generateDeltaSql({ records: [mk(0)], catalogVersion: "q0", builtAt: 0 }).nextHashes;
  const v3 = [mk(0)];
  v3[0].prev_gem_listed = true;
  const d3 = generateDeltaSql({ records: v3, prevHashes: legacy, catalogVersion: "q3", builtAt: 3 });
  assert.equal(d3.stats.gemDrops, 1);
  assert.ok(d3.statements.some((x) => x.includes(String(v3[0].pk)) && /gem_score/.test(x)), "written although the hashes match");
  // (and a title that wasn't listed stays unchanged)
  const v4 = [mk(0)];
  v4[0].prev_gem_listed = false;
  const d4 = generateDeltaSql({ records: v4, prevHashes: legacy, catalogVersion: "q4", builtAt: 4 });
  assert.ok(!d4.statements.some((x) => x.includes(String(v4[0].pk)) && /gem_score/.test(x)), "nothing to write");
});

test("gemFollowUpChanged: only follow-up changes that can de-list a gem D1 lists", () => {
  const listed = new Set([7]);
  const isListed = (pk) => listed.has(pk);
  const noCol = () => false;
  const rec = (extra) => Object.assign({ pk: 1, relations: [], collection_id: null, release_date: "2001-01-01" }, extra);
  const prev = (extra) => Object.assign({ relations: [], collection_id: null, release_date: "2001-01-01" }, extra);
  assert.equal(gemFollowUpChanged(rec({}), prev({}), isListed, noCol), false, "nothing changed");
  assert.equal(gemFollowUpChanged(rec({ relations: [{ toPk: 7, rel: "sequel" }] }), prev({}), isListed, noCol), true,
    "a new sequel link to a listed gem");
  assert.equal(gemFollowUpChanged(rec({ relations: [{ toPk: 8, rel: "sequel" }] }), prev({}), isListed, noCol), false,
    "a new sequel link to a title D1 doesn't list");
  assert.equal(gemFollowUpChanged(rec({ relations: [{ toPk: 7, rel: "prequel" }] }), prev({}), isListed, noCol), false,
    "a prequel link only affects the record itself, which isn't listed");
  assert.equal(gemFollowUpChanged(rec({ relations: [{ toPk: 7, rel: "sequel" }] }),
    prev({ relations: [{ to_pk: 7, rel: "sequel" }] }), isListed, noCol), false, "the same link as D1's");
  assert.equal(gemFollowUpChanged(rec({ relations: [{ toPk: 8, rel: "prequel" }], prev_gem_listed: true }), prev({}),
    isListed, noCol), true, "a listed record gains a prequel");
  assert.equal(gemFollowUpChanged(rec({ relations: [], prev_gem_listed: true }),
    prev({ relations: [{ to_pk: 8, rel: "prequel" }] }), isListed, noCol), true, "a listed record's links change");
  assert.equal(gemFollowUpChanged(rec({ relations: [{ toPk: 7, rel: "recommended" }], prev_gem_listed: true }), prev({}),
    isListed, noCol), false, "links the follow-up rule doesn't read");
  const colListed = (cid, pk) => cid === "900" && pk === 1;
  assert.equal(gemFollowUpChanged(rec({ collection_id: 900 }), prev({}), isListed, colListed), true,
    "joins a collection with a listed title");
  assert.equal(gemFollowUpChanged(rec({ collection_id: 900 }), prev({ collection_id: "900" }), isListed, colListed), false,
    "same collection (D1 stores it as text)");
  assert.equal(gemFollowUpChanged(rec({ collection_id: 900, release_date: "1999-01-01" }), prev({ collection_id: "900" }),
    isListed, colListed), true, "moves earlier inside a collection with a listed title");
  assert.equal(gemFollowUpChanged(rec({ collection_id: 901 }), prev({}), isListed, colListed), false,
    "joins a collection with no listed title");
  assert.equal(gemFollowUpChanged(rec({ relations: [{ toPk: 7, rel: "sequel" }] }), null, isListed, noCol), true,
    "a new title linking to a listed gem");
  // "Listed" also means this build gives it a gem score (the builder's isListed), so the link isn't held back
  // while the new gem is written.
  const builtGems = new Set([9]);
  assert.equal(gemFollowUpChanged(rec({ relations: [{ toPk: 9, rel: "sequel" }] }), prev({}),
    (pk) => listed.has(pk) || builtGems.has(pk), noCol), true, "a sequel that becomes a gem this run");
});

test("a follow-up change that can de-list a gem is never deferred by the D1 write budget", async () => {
  const tmp = mkdtempSync(join(tmpdir(), "vera-cat-followup-"));
  try {
    // Run 1: only Horizon (1007) is in the collection, and D1 lists it as a gem.
    const fx1 = join(tmp, "fx1");
    buildTestFixtures(fx1);
    const tmdb1 = JSON.parse(readFileSync(join(fx1, "tmdb.json"), "utf8"));
    delete tmdb1["movie:1006"].belongs_to_collection;
    writeFileSync(join(fx1, "tmdb.json"), JSON.stringify(tmdb1));
    const sum1 = await runCatalogBuild({ mode: "full", fixtures: fx1, out: join(tmp, "out1"), nowMs: Date.parse("2026-12-11T12:00:00Z") });
    const dawnPk = titlePk("movie", 1006);
    const horizonPk = titlePk("movie", 1007);
    const db1 = new DatabaseSync(sum1.outDbPath);
    db1.prepare("UPDATE titles SET gem_score = 800 WHERE pk = ?").run(horizonPk);
    assert.equal(db1.prepare("SELECT collection_id FROM titles WHERE pk = ?").get(dawnPk).collection_id, null);
    db1.close();
    // Run 2: Dawn (earlier) joins the collection, so Horizon becomes a follow-up. Every title's text changes
    // too, and the budget fits no full upsert.
    const fx2 = join(tmp, "fx2");
    buildTestFixtures(fx2);
    const tmdb2 = JSON.parse(readFileSync(join(fx2, "tmdb.json"), "utf8"));
    for (const v of Object.values(tmdb2)) {
      if (v.title) v.title += " (Restored)";
      if (v.name) v.name += " (Restored)";
    }
    writeFileSync(join(fx2, "tmdb.json"), JSON.stringify(tmdb2));
    const sum2 = await runCatalogBuild({
      mode: "full", fixtures: fx2, out: join(tmp, "out2"),
      prevHashes: join(tmp, "out1", "latest-hashes.json"), prevDb: sum1.outDbPath,
      maxD1Writes: 60, nowMs: Date.parse("2026-12-12T12:00:00Z"),
    });
    assert.equal(sum2.deltaStats.gemFollowUps, 2, JSON.stringify(sum2.deltaStats));
    const hashes2 = JSON.parse(readFileSync(join(tmp, "out2", "latest-hashes.json"), "utf8"));
    assert.ok(!hashes2.pending.includes(dawnPk), "Dawn's collection row is written: it de-lists Horizon");
    assert.ok(!hashes2.pending.includes(horizonPk), "Horizon's own new links are written");
    assert.ok(hashes2.pending.length > 0, "other text changes wait");
    const db2 = new DatabaseSync(sum2.outDbPath);
    assert.match(String(db2.prepare("SELECT collection_id FROM titles WHERE pk = ?").get(dawnPk).collection_id), /900/);
    const stored = db2.prepare("SELECT record FROM pending_titles").all().map((r) => JSON.parse(r.record));
    assert.ok(stored.every((r) => !("gem_follow_up_change" in r) && !("prev_gem_listed" in r)), "stamps aren't stored");
    db2.close();
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("a collection change next to a title that becomes a gem this run is never deferred", async () => {
  const tmp = mkdtempSync(join(tmpdir(), "vera-cat-fu-newgem-"));
  try {
    const fx1 = join(tmp, "fx1");
    buildTestFixtures(fx1);
    const sum1 = await runCatalogBuild({ mode: "full", fixtures: fx1, out: join(tmp, "out1"), nowMs: Date.parse("2026-12-11T12:00:00Z") });
    const db1 = new DatabaseSync(sum1.outDbPath);
    const gems = db1.prepare("SELECT pk, gem_score FROM titles WHERE gem_score > 0").all();
    // D1 lists no gem yet (as before Hidden Gem v2).
    db1.prepare("UPDATE titles SET gem_score = 0").run();
    db1.close();
    const gemPk = titlePk("movie", 1001);
    assert.ok(gems.some((g) => g.pk === gemPk), `Quiet Lantern is a gem in this build: ${JSON.stringify(gems)}`);
    const fx2 = join(tmp, "fx2");
    buildTestFixtures(fx2);
    const tmdb2 = JSON.parse(readFileSync(join(fx2, "tmdb.json"), "utf8"));
    for (const v of Object.values(tmdb2)) {
      if (v.title) v.title += " (Restored)";
      if (v.name) v.name += " (Restored)";
    }
    // Dawn (2018) joins Quiet Lantern's (2021) new collection: Quiet Lantern becomes a follow-up.
    tmdb2["movie:1001"].belongs_to_collection = { id: 901, name: "Lantern Collection" };
    tmdb2["movie:1006"].belongs_to_collection = { id: 901, name: "Lantern Collection" };
    writeFileSync(join(fx2, "tmdb.json"), JSON.stringify(tmdb2));
    const sum2 = await runCatalogBuild({
      mode: "full", fixtures: fx2, out: join(tmp, "out2"),
      prevHashes: join(tmp, "out1", "latest-hashes.json"), prevDb: sum1.outDbPath,
      maxD1Writes: 60, nowMs: Date.parse("2026-12-12T12:00:00Z"),
    });
    const hashes2 = JSON.parse(readFileSync(join(tmp, "out2", "latest-hashes.json"), "utf8"));
    assert.ok(!hashes2.pending.includes(titlePk("movie", 1006)), "Dawn's collection row is written");
    assert.ok(hashes2.pending.length > 0, "other text changes wait");
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("a spin-off link to a title that becomes a gem this run is never deferred", async () => {
  const tmp = mkdtempSync(join(tmpdir(), "vera-cat-fu-spinoff-"));
  try {
    // Run 1: Tea & Clouds has no spin-off link yet, and D1 lists no gem.
    const fx1 = join(tmp, "fx1");
    buildTestFixtures(fx1);
    const al1 = JSON.parse(readFileSync(join(fx1, "anilist.json"), "utf8"));
    // Dark Mecha's AniList audience is cut to 8,000 so it sits inside the REV 175 series band (40,000 is past it).
    const quieter = (al) => { for (const m of al) if (m.id === 5003) m.popularity = 8000; };
    for (const m of al1) if (m.id === 5001) m.relations = { edges: [] };
    quieter(al1);
    writeFileSync(join(fx1, "anilist.json"), JSON.stringify(al1));
    const sum1 = await runCatalogBuild({ mode: "full", fixtures: fx1, out: join(tmp, "out1"), nowMs: Date.parse("2026-12-11T12:00:00Z") });
    const teaPk = titlePk("tv", 3003);
    const mechaPk = titlePk("tv", 3004);
    const db1 = new DatabaseSync(sum1.outDbPath);
    assert.equal(db1.prepare("SELECT COUNT(*) AS n FROM title_relations WHERE from_pk = ?").get(teaPk).n, 0);
    db1.prepare("UPDATE titles SET gem_score = 0").run();
    db1.close();
    // Run 2: the link arrives (Dark Mecha is Tea & Clouds' spin-off) and Dark Mecha gets a gem score.
    const fx2 = join(tmp, "fx2");
    buildTestFixtures(fx2);
    const tmdb2 = JSON.parse(readFileSync(join(fx2, "tmdb.json"), "utf8"));
    for (const v of Object.values(tmdb2)) {
      if (v.title) v.title += " (Restored)";
      if (v.name) v.name += " (Restored)";
    }
    writeFileSync(join(fx2, "tmdb.json"), JSON.stringify(tmdb2));
    const al2 = JSON.parse(readFileSync(join(fx2, "anilist.json"), "utf8"));
    quieter(al2);
    writeFileSync(join(fx2, "anilist.json"), JSON.stringify(al2));
    const sum2 = await runCatalogBuild({
      mode: "full", fixtures: fx2, out: join(tmp, "out2"),
      prevHashes: join(tmp, "out1", "latest-hashes.json"), prevDb: sum1.outDbPath,
      maxD1Writes: 60, nowMs: Date.parse("2026-12-12T12:00:00Z"),
    });
    const db2 = new DatabaseSync(sum2.outDbPath);
    // Dark Mecha's own row may wait (it waits here); its gem score lands later, after the link that de-lists it.
    const mecha = db2.prepare("SELECT record FROM pending_titles WHERE pk = ?").get(mechaPk);
    const mechaGem = mecha ? JSON.parse(mecha.record).gem_score : db2.prepare("SELECT gem_score FROM titles WHERE pk = ?").get(mechaPk).gem_score;
    assert.ok(mechaGem > 0, "Dark Mecha is a gem in this build");
    db2.close();
    const hashes2 = JSON.parse(readFileSync(join(tmp, "out2", "latest-hashes.json"), "utf8"));
    assert.ok(!hashes2.pending.includes(teaPk), "Tea & Clouds' spin-off link is written: it de-lists Dark Mecha");
    assert.ok(hashes2.pending.length > 0, "other text changes wait");
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("a deferred title keeps D1's row in the snapshot and is applied by the next daily run", async () => {
  const tmp = mkdtempSync(join(tmpdir(), "vera-cat-pending-"));
  try {
    const fx1 = join(tmp, "fx1");
    buildTestFixtures(fx1);
    const sum1 = await runCatalogBuild({ mode: "full", fixtures: fx1, out: join(tmp, "out1"), nowMs: Date.parse("2026-12-11T12:00:00Z") });
    // Every title's text changes, so every title is a full upsert; the budget fits only some.
    const fx2 = join(tmp, "fx2");
    buildTestFixtures(fx2);
    const tmdbAll = JSON.parse(readFileSync(join(fx2, "tmdb.json"), "utf8"));
    for (const v of Object.values(tmdbAll)) {
      if (v.title) v.title += " (Restored)";
      if (v.name) v.name += " (Restored)";
    }
    // Sunny Bear is re-rated R: an audience change, written whatever the budget.
    tmdbAll["movie:1005"].release_dates.results[0].release_dates[0].certification = "R";
    writeFileSync(join(fx2, "tmdb.json"), JSON.stringify(tmdbAll));
    const sum2 = await runCatalogBuild({
      mode: "full", fixtures: fx2, out: join(tmp, "out2"),
      prevHashes: join(tmp, "out1", "latest-hashes.json"), prevDb: sum1.outDbPath,
      maxD1Writes: 60, nowMs: Date.parse("2026-12-12T12:00:00Z"),
    });
    // The budget fits no full upsert: only the audience change is written, everything else waits.
    assert.equal(sum2.deltaStats.audienceChanges, 1, JSON.stringify(sum2.deltaStats));
    assert.equal(sum2.deltaStats.fullUpserts, 1);
    assert.equal(sum2.deltaStats.deferred, 9);
    const bearPk = titlePk("movie", 1005);
    const hashes2 = JSON.parse(readFileSync(join(tmp, "out2", "latest-hashes.json"), "utf8"));
    assert.equal(hashes2.pending.length, sum2.deltaStats.deferred);
    const db1 = new DatabaseSync(sum1.outDbPath);
    const db2 = new DatabaseSync(sum2.outDbPath);
    const pendingPks = db2.prepare("SELECT pk FROM pending_titles ORDER BY pk").all().map((r) => r.pk);
    assert.deepEqual(pendingPks, hashes2.pending);
    assert.ok(!pendingPks.includes(bearPk), "the re-rated title is not queued");
    const bear = db2.prepare("SELECT title, age_rating, kids_safe FROM titles WHERE pk = ?").get(bearPk);
    assert.match(bear.title, /\(Restored\)$/);
    assert.equal(bear.kids_safe, 0);
    assert.ok(bear.age_rating >= 17, `age ${bear.age_rating}`);
    for (const pk of pendingPks) {
      // The snapshot holds what D1 holds: the old row and its old child rows, plus the record to apply later.
      const row1 = db1.prepare("SELECT title, meta_hash FROM titles WHERE pk = ?").get(pk);
      const row2 = db2.prepare("SELECT title, meta_hash FROM titles WHERE pk = ?").get(pk);
      assert.deepEqual({ ...row2 }, { ...row1 });
      const tagsOf = (db) => db.prepare("SELECT tag FROM title_tags WHERE title_pk = ? ORDER BY tag").all(pk).map((r) => r.tag);
      assert.deepEqual(tagsOf(db2), tagsOf(db1));
      assert.equal(hashes2.titles[String(pk)].m, row1.meta_hash, "hash stays at the applied state");
      const stored = JSON.parse(db2.prepare("SELECT record FROM pending_titles WHERE pk = ?").get(pk).record);
      assert.match(stored.title, /\(Restored\)$/);
    }
    db1.close();
    // A daily run that fetches nothing still applies the queue as stored, and empties it.
    const fxDaily = join(tmp, "fxDaily");
    mkdirSync(fxDaily, { recursive: true });
    writeFileSync(join(fxDaily, "tmdb.json"), JSON.stringify({}));
    const sumDaily = await runCatalogBuild({
      mode: "daily", fixtures: fxDaily, out: join(tmp, "outDaily"),
      prevHashes: join(tmp, "out2", "latest-hashes.json"), prevDb: sum2.outDbPath,
      nowMs: Date.parse("2026-12-13T12:00:00Z"),
    });
    assert.equal(sumDaily.deltaStats.carriedPending, pendingPks.length);
    assert.equal(sumDaily.deltaStats.fullUpserts, pendingPks.length);
    assert.equal(sumDaily.deltaStats.deferred, 0);
    const hashesD = JSON.parse(readFileSync(join(tmp, "outDaily", "latest-hashes.json"), "utf8"));
    assert.deepEqual(hashesD.pending, []);
    const dbD = new DatabaseSync(sumDaily.outDbPath);
    for (const pk of pendingPks) {
      assert.match(dbD.prepare("SELECT title FROM titles WHERE pk = ?").get(pk).title, /\(Restored\)$/);
      assert.equal(dbD.prepare("SELECT meta_hash FROM titles WHERE pk = ?").get(pk).meta_hash, hashesD.titles[String(pk)].m);
    }
    assert.equal(dbD.prepare("SELECT COUNT(*) AS c FROM pending_titles").get().c, 0);
    dbD.close();
    db2.close();
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("column UPDATE cost is the row plus every index its SET can touch (measured on D1)", () => {
  // 8 plain sort indexes (2 rated) + kids_score + kids_all_score + anime_score + 2 tv_ep indexes.
  assert.equal(D1_ROW_COST.titleColumn, 14);
  assert.equal(D1_ROW_COST.meta, 1);
});

test("buildCanonicalFranchises: TVDB alignment, curated supplements/overrides, AniList components, and 0-vote R2 stubs", async () => {
  const mkRec = ({ media, tmdbId, imdbId, title, releaseDate, posterPath = "/p.jpg" }) => ({
    pk: titlePk(media, tmdbId),
    id: `${media}:${tmdbId}`,
    media,
    tmdb_id: tmdbId,
    imdb_id: imdbId,
    title,
    year: releaseDate ? Number(releaseDate.slice(0, 4)) : null,
    release_date: releaseDate,
    poster_path: posterPath,
    collection_id: null,
    relations: [],
  });
  const atla = mkRec({ media: "tv", tmdbId: 246, imdbId: "tt0417299", title: "Avatar: The Last Airbender", releaseDate: "2005-02-21" });
  const korra = mkRec({ media: "tv", tmdbId: 33880, imdbId: "tt1695360", title: "The Legend of Korra", releaseDate: "2012-04-14" });
  const mad1 = mkRec({ media: "movie", tmdbId: 953, imdbId: "tt0351283", title: "Madagascar", releaseDate: "2005-05-25" });
  const mad3 = mkRec({ media: "movie", tmdbId: 80321, imdbId: "tt1277953", title: "Madagascar 3", releaseDate: "2012-06-06" });
  const peng = mkRec({ media: "movie", tmdbId: 270946, imdbId: "tt1911658", title: "Penguins of Madagascar", releaseDate: "2014-11-22" });
  const adv = mkRec({ media: "tv", tmdbId: 15260, imdbId: "tt1305826", title: "Adventure Time", releaseDate: "2010-04-05" });
  const ani1 = mkRec({ media: "tv", tmdbId: 70001, imdbId: "tt7000001", title: "Star Quest", releaseDate: "2020-01-01" });
  const ani2 = mkRec({ media: "movie", tmdbId: 70002, imdbId: "tt7000002", title: "Star Quest: Movie", releaseDate: "2022-05-01" });

  const all = [atla, korra, mad1, mad3, peng, adv, ani1, ani2];
  const recordsByPk = new Map(all.map((r) => [r.pk, r]));
  const recordsByImdb = new Map(all.map((r) => [r.imdb_id, r]));

  const tmdbCollections = new Map([
    ["14740", { name: "Madagascar Collection", items: [mad1, mad3] }],
  ]);
  const tvdbFranchises = [
    {
      listId: 8116,
      collectionId: "tvdb:8116",
      name: "Avatar: The Last Airbender Franchise",
      isOfficial: true,
      entities: [
        { media: "tv", imdbId: "tt0417299", name: "Avatar: The Last Airbender", releaseDate: "2005-02-21" },
        { media: "tv", imdbId: "tt1695360", name: "The Legend of Korra", releaseDate: "2012-04-14" },
      ],
    },
    {
      listId: 42,
      collectionId: "tvdb:42",
      name: "Madagascar Franchise",
      isOfficial: true,
      entities: [
        { media: "movie", imdbId: "tt0351283", name: "Madagascar", releaseDate: "2005-05-25" },
        { media: "movie", imdbId: "tt1277953", name: "Madagascar 3", releaseDate: "2012-06-06" },
        { media: "movie", imdbId: "tt1911658", name: "Penguins of Madagascar", releaseDate: "2014-11-22" },
      ],
    },
  ];
  const overrides = {
    supplements: [
      { slug: "avatar-tla", matchImdb: "tt0417299", fallbackName: "Avatar: The Last Airbender Franchise", addImdbs: [{ imdbId: "tt35854736", media: "tv" }] },
    ],
    franchises: [
      {
        id: "vera:adventure-time",
        name: "Adventure Time Collection",
        items: [
          { imdbId: "tt1305826", media: "tv" },
          { imdbId: "tt43616818", media: "tv" },
        ],
      },
    ],
  };
  const pendingAnimeRelations = [
    { fromPk: ani1.pk, relations: [{ rel: "sequel", targetMedia: "movie", targetTmdbId: 70002, targetImdbId: "tt7000002" }] },
  ];
  const fakeTmdbClient = {
    async findByImdb(imdbId) {
      if (imdbId === "tt35854736") return { media: "tv", tmdbId: 284833 };
      return null;
    },
    async fetchDetail(media, tmdbId) {
      if (media === "tv" && tmdbId === 284833) {
        return {
          id: 284833,
          name: "Avatar: Seven Havens",
          first_air_date: "2026-10-09",
          poster_path: "/sh.jpg",
          genres: [{ id: 16 }, { id: 10751 }],
          content_ratings: { results: [{ iso_3166_1: "US", rating: "TV-Y7" }] },
          external_ids: { imdb_id: "tt35854736" },
        };
      }
      return null;
    },
  };

  const { franchiseBlobs, franchiseByTitleBlobs, stats } = await buildCanonicalFranchises({
    recordsByPk,
    recordsByImdb,
    tmdbCollections,
    tvdbFranchises,
    pendingAnimeRelations,
    overrides,
    tmdbClient: fakeTmdbClient,
  });

  // 1. Avatar: Seven Havens (0-vote stub) attached to tvdb:8116 with hydrated TMDB poster + kidsSafe=1, zero D1 row added
  assert.equal(recordsByPk.size, 8, "0-vote stubs must never be inserted into D1 recordsByPk");
  assert.equal(atla.collection_id, "tvdb:8116");
  assert.equal(korra.collection_id, "tvdb:8116");
  assert.equal(franchiseByTitleBlobs.get("tt0417299"), "tvdb:8116");
  assert.equal(franchiseByTitleBlobs.get("tt1695360"), "tvdb:8116");
  assert.equal(franchiseByTitleBlobs.get("tt35854736"), "tvdb:8116");
  const avatarBlob = franchiseBlobs.get("tvdb:8116");
  assert.equal(avatarBlob.name, "Avatar: The Last Airbender Franchise");
  assert.deepEqual(avatarBlob.items.map((x) => x.imdbId), ["tt0417299", "tt1695360", "tt35854736"]);
  const shStub = avatarBlob.items.find((x) => x.imdbId === "tt35854736");
  assert.equal(shStub.stub, true);
  assert.equal(shStub.posterPath, "/sh.jpg");
  assert.equal(shStub.kidsBlocked, 0);
  assert.equal(shStub.kidsSafe, 1);

  // 2. Madagascar TMDB collection aligned into official TVDB franchise tvdb:42 (including spinoff)
  assert.equal(mad1.collection_id, "tvdb:42");
  assert.equal(mad3.collection_id, "tvdb:42");
  assert.equal(peng.collection_id, "tvdb:42");
  assert.deepEqual(franchiseBlobs.get("tvdb:42").items.map((x) => x.imdbId), ["tt0351283", "tt1277953", "tt1911658"]);

  // 3. Adventure Time override: unhydrated stub fails closed (kidsBlocked=1)
  assert.equal(adv.collection_id, "vera:adventure-time");
  assert.equal(franchiseByTitleBlobs.get("tt43616818"), "vera:adventure-time");
  const bmStub = franchiseBlobs.get("vera:adventure-time").items.find((x) => x.imdbId === "tt43616818");
  assert.equal(bmStub.stub, true);
  assert.equal(bmStub.kidsBlocked, 1);

  // 4. AniList connected component
  assert.equal(ani1.collection_id, "ani:tt7000001");
  assert.equal(ani2.collection_id, "ani:tt7000001");
  assert.equal(stats.franchises, 4);
  assert.equal(stats.stubs, 2);

  // 5. Offline fixture loader rejects editorial lists
  const tmp = mkdtempSync(join(tmpdir(), "vera-tvdb-fx-"));
  try {
    const fx = join(tmp, "tvdb-franchises.json");
    writeFileSync(fx, JSON.stringify({
      lists: [
        { id: 10, name: "Best Shows of 2025", isOfficial: true, entities: [{ imdbId: "tt0417299" }, { imdbId: "tt1695360" }] },
        { id: 8116, name: "Avatar Franchise", isOfficial: true, entities: [{ imdbId: "tt0417299", media: "tv" }, { imdbId: "tt1695360", media: "tv" }] },
      ],
    }));
    const loaded = await loadTvdbFranchises({ fixturePath: fx });
    assert.equal(loaded.failed, false);
    assert.deepEqual(loaded.lists.map((l) => l.collectionId), ["tvdb:8116"]);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("canonical franchises Round 1 regressions: TMDB collection extraParts, adult stub drop, unaligned TVDB vs TMDB, stale stub TTL, media mismatch, daily collection_id", async () => {
  const mkRec = ({ media, tmdbId, imdbId, title, releaseDate, posterPath = "/p.jpg" }) => ({
    pk: titlePk(media, tmdbId),
    id: `${media}:${tmdbId}`,
    media,
    tmdb_id: tmdbId,
    imdb_id: imdbId,
    title,
    year: releaseDate ? Number(releaseDate.slice(0, 4)) : null,
    release_date: releaseDate,
    poster_path: posterPath,
    collection_id: null,
    relations: [],
  });

  // 1. Upcoming TMDB collection film fetched via /3/collection/:id (`extraParts`) + adult part dropped
  const film1 = mkRec({ media: "movie", tmdbId: 501, imdbId: "tt5000001", title: "Film One", releaseDate: "2020-01-01" });
  const film2 = mkRec({ media: "movie", tmdbId: 502, imdbId: "tt5000002", title: "Film Two", releaseDate: "2022-01-01" });
  // 2. Movie/TV media mismatch: TVDB calls tt6000001 a "movie", catalog has it as "tv"
  const mismatchTv = mkRec({ media: "tv", tmdbId: 601, imdbId: "tt6000001", title: "Hybrid Special", releaseDate: "2021-01-01" });
  const mismatchTv2 = mkRec({ media: "tv", tmdbId: 602, imdbId: "tt6000002", title: "Hybrid Sequel", releaseDate: "2023-01-01" });
  const otherFilm = mkRec({ media: "movie", tmdbId: 701, imdbId: "tt7000009", title: "Crossover Buddy", releaseDate: "2021-05-01" });

  const all = [film1, film2, mismatchTv, mismatchTv2, otherFilm];
  const recordsByPk = new Map(all.map((r) => [r.pk, r]));
  const recordsByImdb = new Map(all.map((r) => [r.imdb_id, r]));

  const tmdbCache = openTmdbCache(":memory:");
  try {
    // Seed a stale (10-day-old) cached stub for tt8888881 so we verify TTL refresh
    const T0 = 1_700_000_000_000;
    const T1 = T0 + 10 * 86400 * 1000;
    tmdbCache.putImdbMap("tt8888881", "tv", 8881, 0, T0);
    tmdbCache.putDetail("tv", 8881, "tt8888881", {
      id: 8881,
      name: "Upcoming Sequel",
      first_air_date: "2026-01-01",
      poster_path: "/old.jpg",
      genres: [{ id: 16 }],
      external_ids: { imdb_id: "tt8888881" },
    }, T0);

    const tmdbCollections = new Map([
      ["tmdb_col:5", { name: "Film One Collection", items: [film1, film2] }],
    ]);
    const fakeTmdb = {
      async get(path) {
        if (path === "collection/5") {
          return {
            id: 5,
            name: "Film One Collection",
            parts: [
              { id: 501, title: "Film One", release_date: "2020-01-01", poster_path: "/1.jpg", adult: false },
              { id: 502, title: "Film Two", release_date: "2022-01-01", poster_path: "/2.jpg", adult: false },
              { id: 503, title: "Film Three (Upcoming)", release_date: "2027-07-04", poster_path: "/3.jpg", adult: false },
              { id: 504, title: "Adult Parody", release_date: "2025-01-01", poster_path: "/x.jpg", adult: true },
            ],
          };
        }
        return null;
      },
      async findByImdb(imdbId) {
        if (imdbId === "tt9990001") return { media: "movie", tmdbId: 9991 };
        return null;
      },
      async fetchDetail(media, tmdbId) {
        if (media === "movie" && tmdbId === 503) {
          return {
            id: 503,
            title: "Film Three (Upcoming)",
            release_date: "2027-07-04",
            poster_path: "/3.jpg",
            adult: false,
            genres: [{ id: 12 }, { id: 10751 }],
            release_dates: { results: [{ iso_3166_1: "US", release_dates: [{ certification: "PG" }] }] },
            external_ids: { imdb_id: "tt5000003" },
          };
        }
        if (media === "movie" && tmdbId === 9991) {
          // Adult stub tagged Animation + Family — MUST be dropped completely (never kidsSafe, never emitted)
          return {
            id: 9991,
            title: "Adult Animation Trap",
            release_date: "2026-06-01",
            poster_path: "/adult.jpg",
            adult: true,
            genres: [{ id: 16 }, { id: 10751 }],
            external_ids: { imdb_id: "tt9990001" },
          };
        }
        if (media === "tv" && tmdbId === 8881) {
          return {
            id: 8881,
            name: "Upcoming Sequel",
            first_air_date: "2027-09-15",
            poster_path: "/fresh.jpg",
            genres: [{ id: 16 }, { id: 10751 }],
            content_ratings: { results: [{ iso_3166_1: "US", rating: "TV-Y7" }] },
            external_ids: { imdb_id: "tt8888881" },
          };
        }
        return null;
      },
    };

    const extras = await fetchTmdbCollectionExtraParts({
      tmdbCollections,
      recordsByPk,
      tmdbClient: fakeTmdb,
      tmdbCache,
      nowMs: T1,
    });
    assert.equal(extras.added, 1, "upcoming non-adult TMDB collection sequel added; adult part excluded");

    const tvdbFranchises = [
      // Unaligned crossover list sharing ONLY Film One with tmdb_col:5 -> must NOT steal Film One from tmdb_col:5
      {
        listId: 9,
        collectionId: "tvdb:9",
        name: "Weird Crossover Universe",
        isOfficial: true,
        entities: [
          { media: "movie", imdbId: "tt5000001", name: "Film One", releaseDate: "2020-01-01" },
          { media: "movie", imdbId: "tt7000009", name: "Crossover Buddy", releaseDate: "2021-05-01" },
        ],
      },
      // Media mismatch (TVDB says movie for tt6000001 while catalog says tv) + adult stub + stale stub
      {
        listId: 60,
        collectionId: "tvdb:60",
        name: "Hybrid Franchise",
        isOfficial: true,
        entities: [
          { media: "movie", imdbId: "tt6000001", name: "Hybrid Special", releaseDate: "2021-01-01" },
          { media: "tv", imdbId: "tt6000002", name: "Hybrid Sequel", releaseDate: "2023-01-01" },
          { media: "movie", imdbId: "tt9990001", name: "Adult Animation Trap", releaseDate: "2026-06-01" },
          { media: "tv", imdbId: "tt8888881", name: "Upcoming Sequel", releaseDate: "2026-01-01" },
        ],
      },
    ];

    const { franchiseBlobs, franchiseByTitleBlobs } = await buildCanonicalFranchises({
      recordsByPk,
      recordsByImdb,
      tmdbCollections,
      tvdbFranchises,
      tmdbClient: fakeTmdb,
      tmdbCache,
      nowMs: T1,
    });

    // Unaligned TVDB crossover did NOT split Film One from Film Two; upcoming Film Three stub is included
    assert.equal(film1.collection_id, "tmdb_col:5");
    assert.equal(film2.collection_id, "tmdb_col:5");
    assert.equal(franchiseByTitleBlobs.get("tt5000001"), "tmdb_col:5");
    assert.equal(franchiseByTitleBlobs.get("tt5000002"), "tmdb_col:5");
    assert.equal(franchiseByTitleBlobs.get("tt5000003"), "tmdb_col:5");
    assert.deepEqual(
      franchiseBlobs.get("tmdb_col:5").items.map((x) => x.imdbId),
      ["tt5000001", "tt5000002", "tt5000003"],
    );

    // Media mismatch resolved via catalog record's media
    assert.equal(mismatchTv.collection_id, "tvdb:60");
    assert.equal(mismatchTv2.collection_id, "tvdb:60");
    assert.equal(franchiseByTitleBlobs.get("tt6000001"), "tvdb:60");

    // Adult stub dropped completely; stale stub refreshed to 2027-09-15 /fresh.jpg
    const hybItems = franchiseBlobs.get("tvdb:60").items;
    assert.ok(!hybItems.some((x) => x.imdbId === "tt9990001"), "adult stub must be dropped completely");
    assert.equal(franchiseByTitleBlobs.get("tt9990001"), undefined);
    const freshStub = hybItems.find((x) => x.imdbId === "tt8888881");
    assert.equal(freshStub.releaseDate, "2027-09-15");
    assert.equal(freshStub.posterPath, "/fresh.jpg");
    assert.equal(freshStub.kidsSafe, 1);

    // Daily build preserves canonical prevRow.collection_id instead of wiping it
    const dailyRec = assembleCatalogRecord({
      tmdb: {
        media: "tv", tmdbId: 246, title: "Avatar: The Last Airbender", origTitle: "Avatar: The Last Airbender",
        year: 2005, genreIds: [16], keywords: [], people: [], tmdbR: 8.7, tmdbV: 4000, tmdbPop: 50,
      },
      prevRow: { collection_id: "tvdb:8116", awards_mask: 0, kids_blocked: 0 },
      isDaily: true,
      nowMs: T1,
    }).rec;
    assert.equal(dailyRec.collection_id, "tvdb:8116");
  } finally {
    tmdbCache.close();
  }
});

test("loadTvdbFranchises: never throws on bad login, never caches 500 failures for 30d, and refreshes token on 401", async () => {
  const db = new DatabaseSync(":memory:");
  try {
    // 1. Rejected login returns failed=true instead of throwing
    const badLogin = await loadTvdbFranchises({
      apiKey: "bad-key",
      cacheDb: db,
      minDelayMs: 0,
      fetchFn: async () => new Response("unauthorized", { status: 401 }),
    });
    assert.equal(badLogin.failed, true);
    assert.equal(badLogin.stats.loginFailed, true);
    assert.deepEqual(badLogin.lists, []);

    // 2. Entity 500 failure is NOT cached; a healthy run 7 days later recovers immediately
    const T0 = 1_700_000_000_000;
    const T7 = T0 + 7 * 86400 * 1000;
    let healthy = false;
    let loginCount = 0;
    let retriedWithFreshToken = false;
    const mockFetch = async (url, init = {}) => {
      const s = String(url);
      if (s.endsWith("/login")) {
        loginCount++;
        return Response.json({ data: { token: `tok-${loginCount}` } });
      }
      // Exercise 401 token refresh on first healthy list call
      if (healthy && s.includes("lists?page=0") && init.headers && init.headers.Authorization === "Bearer tok-1") {
        return new Response("expired", { status: 401 });
      }
      if (healthy && s.includes("lists?page=0") && init.headers && init.headers.Authorization === "Bearer tok-2") {
        retriedWithFreshToken = true;
      }
      if (s.includes("lists?page=0")) {
        return Response.json({
          data: [{ id: 8116, name: "Avatar Franchise", isOfficial: true }],
          links: { next: null },
        });
      }
      if (s.includes("lists/8116/extended")) {
        return Response.json({
          data: {
            id: 8116,
            name: "Avatar Franchise",
            entities: [{ seriesId: 101, order: 1 }, { seriesId: 102, order: 2 }],
          },
        });
      }
      if (s.includes("series/101/extended")) {
        if (!healthy) return new Response("down", { status: 500 });
        return Response.json({ data: { name: "ATLA", firstAired: "2005-02-21", remoteIds: [{ id: "tt0417299" }] } });
      }
      if (s.includes("series/102/extended")) {
        if (!healthy) return new Response("down", { status: 500 });
        return Response.json({ data: { name: "Korra", firstAired: "2012-04-14", remoteIds: [{ id: "tt1695360" }] } });
      }
      return new Response("not found", { status: 404 });
    };

    const failRun = await loadTvdbFranchises({
      apiKey: "good-key",
      cacheDb: db,
      fetchFn: mockFetch,
      minDelayMs: 0,
      nowMs: T0,
    });
    assert.equal(failRun.failed, true);
    assert.equal(failRun.stats.failedEntities, 2);
    assert.equal(db.prepare("SELECT COUNT(*) AS c FROM tvdb_entities").get().c, 0, "failed entity fetches must never be cached");

    // 7 days later (well inside 30d TTL): TVDB is healthy and first request triggers 401 -> token refresh -> succeeds
    healthy = true;
    loginCount = 0;
    const okRun = await loadTvdbFranchises({
      apiKey: "good-key",
      cacheDb: db,
      fetchFn: mockFetch,
      minDelayMs: 0,
      nowMs: T7,
    });
    assert.equal(retriedWithFreshToken, true, "401 retry must send the refreshed JWT token");
    assert.equal(okRun.failed, false);
    assert.equal(okRun.lists.length, 1);
    assert.deepEqual(okRun.lists[0].entities.map((e) => e.imdbId), ["tt0417299", "tt1695360"]);

    // 3. M3: empty HTTP 200 or non-array data on page 0 returns failed=true
    const empty200 = await loadTvdbFranchises({
      apiKey: "good-key",
      cacheDb: db,
      minDelayMs: 0,
      fetchFn: async (url) => {
        if (String(url).endsWith("/login")) return Response.json({ data: { token: "t" } });
        return Response.json({ status: "failure", data: null });
      },
    });
    assert.equal(empty200.failed, true, "HTTP 200 with status=failure / data=null must fail closed");

    const emptyPage0 = await loadTvdbFranchises({
      apiKey: "good-key",
      cacheDb: db,
      minDelayMs: 0,
      fetchFn: async (url) => {
        if (String(url).endsWith("/login")) return Response.json({ data: { token: "t" } });
        return Response.json({ status: "success", data: [], links: { next: null } });
      },
    });
    assert.equal(emptyPage0.failed, true, "empty page 0 must fail closed");

    // 4. M2: expired cached list + entity fall back to stale cache on 500 instead of silently dropping
    const T40 = T7 + 40 * 86400 * 1000;
    const staleFallback = await loadTvdbFranchises({
      apiKey: "good-key",
      cacheDb: db,
      minDelayMs: 0,
      nowMs: T40,
      fetchFn: async (url) => {
        const s = String(url);
        if (s.endsWith("/login")) return Response.json({ data: { token: "t" } });
        if (s.includes("lists?page=0")) {
          return Response.json({
            status: "success",
            data: [{ id: 8116, name: "Avatar Franchise", isOfficial: true }],
            links: { next: null },
          });
        }
        return new Response("down", { status: 500 });
      },
    });
    assert.equal(staleFallback.failed, false);
    assert.equal(staleFallback.lists.length, 1);
    assert.deepEqual(staleFallback.lists[0].entities.map((e) => e.imdbId), ["tt0417299", "tt1695360"]);

    // 5. Round 3 M1: bad HTTP 200 (`status: "failure", data: null` on entities or `entities: []` on lists)
    //    must NEVER overwrite valid expired cache rows with nulls/empty arrays!
    const bad200OnCached = await loadTvdbFranchises({
      apiKey: "good-key",
      cacheDb: db,
      minDelayMs: 0,
      nowMs: T40,
      fetchFn: async (url) => {
        const s = String(url);
        if (s.endsWith("/login")) return Response.json({ data: { token: "t" } });
        if (s.includes("lists?page=0")) {
          return Response.json({
            status: "success",
            data: [{ id: 8116, name: "Avatar Franchise", isOfficial: true }],
            links: { next: null },
          });
        }
        if (s.includes("lists/8116/extended")) {
          return Response.json({ status: "success", data: { id: 8116, name: "Avatar Franchise", entities: [] } });
        }
        return Response.json({ status: "failure", data: null });
      },
    });
    assert.equal(bad200OnCached.failed, false);
    assert.equal(bad200OnCached.lists.length, 1, "empty HTTP 200 list must keep non-empty stale cached list");
    assert.deepEqual(bad200OnCached.lists[0].entities.map((e) => e.imdbId), ["tt0417299", "tt1695360"], "bad HTTP 200 entity must keep stale cached entity");

    // Bad HTTP 200 entity with NO cache row must count as failed and NOT poison cache
    const dbFresh = new DatabaseSync(":memory:");
    try {
      const badUncached = await loadTvdbFranchises({
        apiKey: "good-key",
        cacheDb: dbFresh,
        minDelayMs: 0,
        nowMs: T40,
        fetchFn: async (url) => {
          const s = String(url);
          if (s.endsWith("/login")) return Response.json({ data: { token: "t" } });
          if (s.includes("lists?page=0")) {
            return Response.json({
              status: "success",
              data: [{ id: 8116, name: "Avatar Franchise", isOfficial: true }],
              links: { next: null },
            });
          }
          if (s.includes("lists/8116/extended")) {
            return Response.json({
              status: "success",
              data: { id: 8116, name: "Avatar Franchise", entities: [{ seriesId: 101, order: 1 }, { seriesId: 102, order: 2 }] },
            });
          }
          return Response.json({ status: "failure", data: null });
        },
      });
      assert.equal(badUncached.failed, true, "uncached bad HTTP 200 entity must fail closed");
      assert.equal(dbFresh.prepare("SELECT COUNT(*) AS c FROM tvdb_entities").get().c, 0, "bad HTTP 200 entity must not be cached");
    } finally {
      dbFresh.close();
    }
  } finally {
    db.close();
  }
});

test("canonical franchises Round 2 regressions: M1 aligned TMDB protection, M4 supplement pin, L2 cross-media dedup, L3 no shared imdb_map not_found, L4 degraded full build", async () => {
  const mkRec = ({ media, tmdbId, imdbId, title, releaseDate, kidsBlocked = 0, kidsSafe = 1 }) => ({
    pk: titlePk(media, tmdbId),
    id: `${media}:${tmdbId}`,
    media,
    tmdb_id: tmdbId,
    imdb_id: imdbId,
    title,
    year: releaseDate ? Number(releaseDate.slice(0, 4)) : null,
    release_date: releaseDate,
    poster_path: "/p.jpg",
    kids_blocked: kidsBlocked,
    kids_safe: kidsSafe,
    unrated_kids_safe: 0,
    age_rating: 7,
    collection_id: null,
    relations: [],
  });

  // M1: Saga 1-3 align to tvdb:10 (4 members), smaller crossover tvdb:11 has Saga 1 + Other -> Saga 1 stays in tvdb:10
  const saga1 = mkRec({ media: "movie", tmdbId: 1001, imdbId: "tt1000001", title: "Saga 1", releaseDate: "2010-01-01" });
  const saga2 = mkRec({ media: "movie", tmdbId: 1002, imdbId: "tt1000002", title: "Saga 2", releaseDate: "2012-01-01" });
  const saga3 = mkRec({ media: "movie", tmdbId: 1003, imdbId: "tt1000003", title: "Saga 3", releaseDate: "2014-01-01" });
  const sagaTv = mkRec({ media: "tv", tmdbId: 1004, imdbId: "tt1000004", title: "Saga Series", releaseDate: "2015-01-01" });
  const other = mkRec({ media: "movie", tmdbId: 1005, imdbId: "tt1000005", title: "Other Crossover", releaseDate: "2011-01-01" });

  // M4: Anchor in tvdb:20 (2 items) and tvdb:21 (3 items); supplement adds 2 items to tvdb:20 (making it 4) -> anchor pinned to tvdb:20
  const anc = mkRec({ media: "tv", tmdbId: 2001, imdbId: "tt2000001", title: "Anchor Show", releaseDate: "2005-01-01" });
  const sib20 = mkRec({ media: "tv", tmdbId: 2002, imdbId: "tt2000002", title: "Anchor Sequel", releaseDate: "2012-01-01" });
  const sib21a = mkRec({ media: "tv", tmdbId: 2003, imdbId: "tt2000003", title: "Broad 1", releaseDate: "2010-01-01" });
  const sib21b = mkRec({ media: "tv", tmdbId: 2004, imdbId: "tt2000004", title: "Broad 2", releaseDate: "2011-01-01" });

  // L2: Absent title disagreeing on movie vs tv must dedupe to 1 item (never satisfy >= 2 on its own)
  const solo = mkRec({ media: "tv", tmdbId: 3001, imdbId: "tt3000001", title: "Solo Show", releaseDate: "2020-01-01" });

  const all = [saga1, saga2, saga3, sagaTv, other, anc, sib20, sib21a, sib21b, solo];
  const recordsByPk = new Map(all.map((r) => [r.pk, r]));
  const recordsByImdb = new Map(all.map((r) => [r.imdb_id, r]));

  const tmdbCache = openTmdbCache(":memory:");
  try {
    const { franchiseBlobs, franchiseByTitleBlobs } = await buildCanonicalFranchises({
      recordsByPk,
      recordsByImdb,
      tmdbCollections: new Map([["tmdb_col:100", { name: "Saga Collection", items: [saga1, saga2, saga3] }]]),
      tvdbFranchises: [
        {
          listId: 10,
          collectionId: "tvdb:10",
          name: "Saga Franchise",
          isOfficial: true,
          entities: [
            { media: "movie", imdbId: "tt1000001", name: "Saga 1", releaseDate: "2010-01-01" },
            { media: "movie", imdbId: "tt1000002", name: "Saga 2", releaseDate: "2012-01-01" },
            { media: "movie", imdbId: "tt1000003", name: "Saga 3", releaseDate: "2014-01-01" },
            { media: "tv", imdbId: "tt1000004", name: "Saga Series", releaseDate: "2015-01-01" },
          ],
        },
        {
          listId: 11,
          collectionId: "tvdb:11",
          name: "Random Crossover",
          isOfficial: true,
          entities: [
            { media: "movie", imdbId: "tt1000001", name: "Saga 1", releaseDate: "2010-01-01" },
            { media: "movie", imdbId: "tt1000005", name: "Other Crossover", releaseDate: "2011-01-01" },
          ],
        },
        {
          listId: 20,
          collectionId: "tvdb:20",
          name: "Anchor Franchise",
          isOfficial: true,
          entities: [
            { media: "tv", imdbId: "tt2000001", name: "Anchor Show", releaseDate: "2005-01-01" },
            { media: "tv", imdbId: "tt2000002", name: "Anchor Sequel", releaseDate: "2012-01-01" },
          ],
        },
        {
          listId: 21,
          collectionId: "tvdb:21",
          name: "Broader Anchor Universe",
          isOfficial: true,
          entities: [
            { media: "tv", imdbId: "tt2000001", name: "Anchor Show", releaseDate: "2005-01-01" },
            { media: "tv", imdbId: "tt2000003", name: "Broad 1", releaseDate: "2010-01-01" },
            { media: "tv", imdbId: "tt2000004", name: "Broad 2", releaseDate: "2011-01-01" },
          ],
        },
        {
          listId: 30,
          collectionId: "tvdb:30",
          name: "Duplicate Absent Franchise",
          isOfficial: true,
          entities: [
            { media: "movie", imdbId: "tt3000001", name: "Solo Show", releaseDate: "2020-01-01" },
            { media: "tv", imdbId: "tt3000001", name: "Solo Show", releaseDate: "2020-01-01" },
          ],
        },
      ],
      overrides: {
        supplements: [
          {
            slug: "anchor",
            matchImdb: "tt2000001",
            addImdbs: [
              { imdbId: "tt2000091", media: "tv" },
              { imdbId: "tt2000092", media: "tv" },
            ],
          },
        ],
        franchises: [],
      },
      tmdbClient: {
        async findByImdb() { return null; },
        async fetchDetail() { return null; },
      },
      tmdbCache,
    });

    // M1: Saga 1 stays in tvdb:10 with Saga 2 & 3 (never stolen by smaller tvdb:11)
    assert.equal(saga1.collection_id, "tvdb:10");
    assert.equal(saga2.collection_id, "tvdb:10");
    assert.equal(saga3.collection_id, "tvdb:10");
    assert.equal(franchiseByTitleBlobs.get("tt1000001"), "tvdb:10");
    // M5: D1 roster entries carry explicit audience metadata
    const saga1Item = franchiseBlobs.get("tvdb:10").items.find((x) => x.imdbId === "tt1000001");
    assert.equal(saga1Item.kidsBlocked, 0);
    assert.equal(saga1Item.kidsSafe, 1);

    // M4: Anchor & both supplement additions stay pinned together in tvdb:20
    assert.equal(anc.collection_id, "tvdb:20");
    assert.equal(franchiseByTitleBlobs.get("tt2000001"), "tvdb:20");
    assert.equal(franchiseByTitleBlobs.get("tt2000091"), "tvdb:20");
    assert.equal(franchiseByTitleBlobs.get("tt2000092"), "tvdb:20");

    // L2: Duplicate movie+tv entry for same IMDb ID collapses to 1 member -> dropped (< 2)
    assert.equal(franchiseBlobs.has("tvdb:30"), false);
    assert.equal(solo.collection_id, null);

    // L3: Stub miss must NOT write not_found=1 into shared imdb_map
    assert.equal(tmdbCache.getImdbMap("tt2000091"), null);

    // Round 3 M2: A supplement-pinned movie whose TMDB collection bound to another franchise
    // MUST still resolve to the pinned franchise instead of ending up with no franchise.
    const pinMov1 = mkRec({ media: "movie", tmdbId: 4001, imdbId: "tt4000001", title: "Pin Film 1", releaseDate: "2020-01-01" });
    const pinMov2 = mkRec({ media: "movie", tmdbId: 4002, imdbId: "tt4000002", title: "Pin Film 2", releaseDate: "2022-01-01" });
    const pinTv = mkRec({ media: "tv", tmdbId: 4003, imdbId: "tt4000003", title: "Pin Series", releaseDate: "2019-01-01" });
    const pinTv2 = mkRec({ media: "tv", tmdbId: 4004, imdbId: "tt4000004", title: "Pin Series 2", releaseDate: "2021-01-01" });
    const pinAll = [pinMov1, pinMov2, pinTv, pinTv2];
    const pinRes = await buildCanonicalFranchises({
      recordsByPk: new Map(pinAll.map((r) => [r.pk, r])),
      recordsByImdb: new Map(pinAll.map((r) => [r.imdb_id, r])),
      tmdbCollections: new Map([["tmdb_col:400", { name: "Pin Film Collection", items: [pinMov1, pinMov2] }]]),
      tvdbFranchises: [{
        listId: 400,
        collectionId: "tvdb:400",
        name: "Pin TV Franchise",
        isOfficial: true,
        entities: [
          { media: "tv", imdbId: "tt4000003", name: "Pin Series", releaseDate: "2019-01-01" },
          { media: "tv", imdbId: "tt4000004", name: "Pin Series 2", releaseDate: "2021-01-01" },
        ],
      }],
      overrides: {
        supplements: [{
          slug: "pin-tv",
          matchImdb: "tt4000003",
          addImdbs: [{ imdbId: "tt4000001", media: "movie", name: "Pin Film 1" }],
        }],
        franchises: [],
      },
    });
    assert.equal(pinMov1.collection_id, "tvdb:400");
    assert.equal(pinRes.franchiseByTitleBlobs.get("tt4000001"), "tvdb:400");
  } finally {
    tmdbCache.close();
  }

  // L4: End-to-end degraded full build preserves prior collection_id & relations and writes 0 franchise R2 shards
  const tmp = mkdtempSync(join(tmpdir(), "vera-degraded-fr-"));
  try {
    const fxDir = join(tmp, "fixtures");
    buildTestFixtures(fxDir);
    writeFileSync(join(fxDir, "tvdb-franchises.json"), JSON.stringify({
      lists: [{
        id: 8116,
        name: "Spider-Man Franchise",
        isOfficial: true,
        entities: [
          { media: "movie", imdbId: "tt9000006", name: "Spider-Man: Dawn", releaseDate: "2018-01-01" },
          { media: "movie", imdbId: "tt9000007", name: "Spider-Man: Horizon", releaseDate: "2021-01-01" },
          { media: "tv", imdbId: "tt9000002", name: "Signal Peak", releaseDate: "2022-01-01" },
        ],
      }],
    }));

    const out1 = join(tmp, "out1");
    const sum1 = await runCatalogBuild({ mode: "full", fixtures: fxDir, out: out1, nowMs: 1_700_000_000_000 });
    assert.equal(sum1.franchiseStats.tvdbDegraded, false);
    assert.ok(sum1.r2.franchiseShards > 0);
    assert.ok(sum1.r2.franchiseByTitleShards > 0);

    const db1 = new DatabaseSync(sum1.outDbPath);
    let prevColRelCount = 0;
    try {
      prevColRelCount = db1.prepare("SELECT COUNT(*) AS c FROM title_relations WHERE rel = 'collection'").get().c;
    } finally {
      db1.close();
    }
    assert.ok(prevColRelCount >= 6);

    // Second full run with TVDB returning HTTP 500 -> degraded, keeps tvdb:8116 + relations, writes 0 franchise shards
    // and removes any stale `r2/franchise-checked.json` left in a reused `--out` directory (S3).
    const out2 = join(tmp, "out2");
    mkdirSync(join(out2, "r2"), { recursive: true });
    writeFileSync(join(out2, "r2", "franchise-checked.json"), JSON.stringify(["tv:stale"]));
    const sum2 = await runCatalogBuild({
      mode: "full",
      fixtures: fxDir,
      out: out2,
      prevDb: sum1.outDbPath,
      prevHashes: join(out1, "latest-hashes.json"),
      tvdbApiKey: "mock-live-key",
      tvdbFetchFn: async (url) => (String(url).endsWith("/login")
        ? Response.json({ data: { token: "t" } })
        : new Response("down", { status: 500 })),
      nowMs: 1_700_086_400_000,
    });
    assert.equal(sum2.franchiseStats.tvdbDegraded, true);
    assert.equal(sum2.r2.franchiseShards, 0, "degraded full build must not overwrite franchises/ R2 shards");
    assert.equal(sum2.r2.franchiseByTitleShards, 0, "degraded full build must not overwrite franchise-by-title/ R2 shards");
    assert.equal(existsSync(join(out2, "r2", "franchise-checked.json")), false, "degraded/withheld full build must delete stale franchise-checked.json in reused --out");
    const db2 = new DatabaseSync(sum2.outDbPath);
    try {
      const cols = db2.prepare("SELECT imdb_id, collection_id FROM titles WHERE imdb_id IN ('tt9000002','tt9000006','tt9000007') ORDER BY imdb_id").all().map((r) => ({ ...r }));
      assert.deepEqual(cols, [
        { imdb_id: "tt9000002", collection_id: "tvdb:8116" },
        { imdb_id: "tt9000006", collection_id: "tvdb:8116" },
        { imdb_id: "tt9000007", collection_id: "tvdb:8116" },
      ]);
      assert.equal(db2.prepare("SELECT COUNT(*) AS c FROM title_relations WHERE rel = 'collection'").get().c, prevColRelCount);
    } finally {
      db2.close();
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  }
});

test("canonical franchises edge-case pass: bounded AniList <= 100, no stranded title after adult-stub drop, tmdbCol + alias redirect, and partial-date sort", async () => {
  const mkRec = ({ media, tmdbId, imdbId, title, releaseDate, pop = 500, score = 700 }) => ({
    pk: titlePk(media, tmdbId),
    id: `${media}:${tmdbId}`,
    media,
    tmdb_id: tmdbId,
    imdb_id: imdbId,
    title,
    year: releaseDate ? Number(String(releaseDate).slice(0, 4)) : null,
    release_date: releaseDate,
    poster_path: "/p.jpg",
    pop,
    score,
    kids_safe: 1,
    kids_blocked: 0,
    unrated_kids_safe: 0,
    age_rating: 8,
    collection_id: null,
    relations: [],
  });

  // 1. Dropped 2-item TVDB list (adult stub removed) must NOT strand a title that also belongs to a valid 3-item franchise
  const hero1 = mkRec({ media: "movie", tmdbId: 101, imdbId: "tt1010001", title: "Hero 1", releaseDate: "2020-03-01" });
  const hero2 = mkRec({ media: "movie", tmdbId: 102, imdbId: "tt1010002", title: "Hero 2", releaseDate: "2022-05-01" });
  const hero3 = mkRec({ media: "movie", tmdbId: 103, imdbId: "tt1010003", title: "Hero 3", releaseDate: "2022" });

  // 2. Mega AniList component (108 titles) must cap at 100 and never map dropped titles to the franchise
  const megaAnime = [];
  const pendingAnimeRelations = [];
  for (let i = 0; i < 108; i++) {
    const rec = mkRec({
      media: "tv",
      tmdbId: 5000 + i,
      imdbId: `tt500${String(i).padStart(4, "0")}`,
      title: `MegaAnime ${i}`,
      releaseDate: `${1980 + Math.floor(i / 4)}-${String((i % 12) + 1).padStart(2, "0")}-01`,
      pop: i === 0 ? 100 : (1000 - i),
    });
    megaAnime.push(rec);
  }
  for (let i = 0; i < megaAnime.length - 1; i++) {
    pendingAnimeRelations.push({
      fromPk: megaAnime[i].pk,
      relations: [{ rel: "sequel", targetMedia: "tv", targetTmdbId: megaAnime[i + 1].tmdb_id }],
    });
  }

  const all = [hero1, hero2, hero3, ...megaAnime];
  const recordsByPk = new Map(all.map((r) => [r.pk, r]));
  const recordsByImdb = new Map(all.map((r) => [r.imdb_id, r]));

  const fakeTmdb = {
    async findByImdb(imdbId) {
      if (imdbId === "tt9998888") return { media: "movie", tmdbId: 9998888 };
      return null;
    },
    async fetchDetail(media, tmdbId) {
      if (media === "movie" && tmdbId === 9998888) {
        return { id: 9998888, title: "Adult Parody", adult: true, external_ids: { imdb_id: "tt9998888" } };
      }
      return null;
    },
  };

  const tmdbCollections = new Map([
    ["tmdb_col:555", { name: "Hero Trilogy", items: [hero1, hero2] }],
  ]);

  const built = await buildCanonicalFranchises({
    recordsByPk,
    recordsByImdb,
    tmdbCollections,
    tvdbFranchises: [
      // Tighter 2-item list that dies when adult stub tt9998888 is dropped
      {
        listId: 10,
        collectionId: "tvdb:10",
        name: "Tiny Adult Pair",
        isOfficial: true,
        entities: [
          { media: "movie", imdbId: "tt1010001", name: "Hero 1", releaseDate: "2020-03-01" },
          { media: "movie", imdbId: "tt9998888", name: "Adult Parody", releaseDate: "2021-01-01" },
        ],
      },
      // Valid 3-item official franchise that aligns with tmdb_col:555
      {
        listId: 20,
        collectionId: "tvdb:20",
        name: "Hero Universe",
        isOfficial: true,
        entities: [
          { media: "movie", imdbId: "tt1010001", name: "Hero 1", releaseDate: "2020-03-01" },
          { media: "movie", imdbId: "tt1010002", name: "Hero 2", releaseDate: "2022-05-01" },
          { media: "movie", imdbId: "tt1010003", name: "Hero 3", releaseDate: "2022" },
        ],
      },
    ],
    pendingAnimeRelations,
    tmdbClient: fakeTmdb,
  });

  // Hero 1 is NOT stranded — falls through cleanly to surviving tvdb:20
  assert.equal(built.franchiseBlobs.has("tvdb:10"), false, "2-item list with dropped adult stub must not survive");
  assert.equal(hero1.collection_id, "tvdb:20");
  assert.equal(built.franchiseByTitleBlobs.get("tt1010001"), "tvdb:20");
  // Alias redirect for daily-ingested sequels carrying raw tmdb_col:555 -> tvdb:20
  assert.equal(built.franchiseByTitleBlobs.get("tmdb_col:555"), "tvdb:20");
  // Full date 2022-05-01 sorts BEFORE year-only 2022, and tmdbCol + explicit aliases are emitted cleanly
  const heroBlob = built.franchiseBlobs.get("tvdb:20");
  assert.deepEqual(heroBlob.items.map((x) => x.imdbId), ["tt1010001", "tt1010002", "tt1010003"]);
  assert.deepEqual(heroBlob.aliases, ["tmdb_col:555"]);
  assert.equal(heroBlob.items[0].tmdbCol, "tmdb_col:555");
  assert.equal(heroBlob.items[1].tmdbCol, "tmdb_col:555");
  assert.equal(heroBlob.items[2].tmdbCol, undefined);

  // Unaligned crossover film (e.g. Freddy vs. Jason in Elm Street TVDB list + unaligned Friday TMDB collection)
  // must NOT add the unaligned TMDB collection into `aliases`!
  const elm1 = mkRec({ media: "movie", tmdbId: 801, imdbId: "tt8010001", title: "Elm 1", releaseDate: "1984-01-01" });
  const fvj = mkRec({ media: "movie", tmdbId: 802, imdbId: "tt8010002", title: "Freddy vs. Jason", releaseDate: "2003-08-15" });
  const fri1 = mkRec({ media: "movie", tmdbId: 803, imdbId: "tt8010003", title: "Friday 1", releaseDate: "1980-05-09" });
  const crossAll = [elm1, fvj, fri1];
  const crossBuilt = await buildCanonicalFranchises({
    recordsByPk: new Map(crossAll.map((r) => [r.pk, r])),
    recordsByImdb: new Map(crossAll.map((r) => [r.imdb_id, r])),
    tmdbCollections: new Map([
      ["tmdb_col:friday", { name: "Friday the 13th Collection", items: [fri1, fvj] }],
    ]),
    tvdbFranchises: [
      {
        listId: 80,
        collectionId: "tvdb:80",
        name: "A Nightmare on Elm Street Franchise",
        isOfficial: true,
        entities: [
          { media: "movie", imdbId: "tt8010001", name: "Elm 1", releaseDate: "1984-01-01" },
          { media: "movie", imdbId: "tt8010002", name: "Freddy vs. Jason", releaseDate: "2003-08-15" },
        ],
      },
    ],
  });
  assert.equal(crossBuilt.franchiseBlobs.get("tvdb:80").aliases, undefined, "unaligned crossover TMDB collection must never enter aliases");
  assert.equal(crossBuilt.franchiseBlobs.get("tvdb:80").items.find((x) => x.imdbId === "tt8010002").tmdbCol, "tmdb_col:friday");

  // Mega AniList component capped at 100; unkept entries have no collection_id or franchise-by-title mapping
  const megaCid = "ani:tt5000000";
  const megaBlob = built.franchiseBlobs.get(megaCid);
  assert.equal(megaBlob.items.length, 100);
  assert.ok(megaBlob.items.some((x) => x.imdbId === "tt5000000"), "anchor preserved");
  const droppedAnime = megaAnime.filter((r) => !megaBlob.items.some((x) => x.imdbId === r.imdb_id));
  assert.equal(droppedAnime.length, 8);
  for (const r of droppedAnime) {
    assert.equal(r.collection_id, null, "dropped mega-anime member must not get stale collection_id");
    assert.equal(built.franchiseByTitleBlobs.has(r.imdb_id), false, "dropped mega-anime member must not map in franchise-by-title");
  }
});

test("REV 192 unified franchise graph: real-mapping Ghost in the Shell unification, crossover isolation, Wikidata zero-leftover/timeout guards, and AniList stub/lock safety", async () => {
  const mkRec = ({ media, tmdbId, imdbId, title, releaseDate, posterPath = "/p.jpg" }) => ({
    pk: titlePk(media, tmdbId),
    id: `${media}:${tmdbId}`,
    media,
    tmdb_id: tmdbId,
    imdb_id: imdbId,
    title,
    year: releaseDate ? Number(releaseDate.slice(0, 4)) : null,
    release_date: releaseDate,
    poster_path: posterPath,
    collection_id: null,
    relations: [],
  });

  // 1. Real-mapping Ghost in the Shell scenario:
  //    - AniList 17187/19191/19193/19195 (Arise Border 1..4) are MISSING from Fribb (just like real Fribb!)
  //    - Arise Border 1 (tt2636124) is a 0-vote R2 stub inside tmdb_col:196753 (no D1 row!)
  //    - SAC OVAs (tt0856797, tt1024215) are folded by Fribb into SAC tv:1095
  //    - SAC_2045 (tt9466298) is attached via deferred supplement on tt0346314
  const g1995 = mkRec({ media: "movie", tmdbId: 9323, imdbId: "tt0113568", title: "Ghost in the Shell", releaseDate: "1995-11-18" });
  const gInno = mkRec({ media: "movie", tmdbId: 12140, imdbId: "tt0347246", title: "Ghost in the Shell 2: Innocence", releaseDate: "2004-03-06" });
  const g20 = mkRec({ media: "movie", tmdbId: 14037, imdbId: "tt1260502", title: "Ghost in the Shell 2.0", releaseDate: "2008-07-12" });
  const gSac = mkRec({ media: "tv", tmdbId: 1095, imdbId: "tt0346314", title: "Ghost in the Shell: Stand Alone Complex", releaseDate: "2002-10-01" });
  const gLm = mkRec({ media: "movie", tmdbId: 17118, imdbId: "tt1024215", title: "Ghost in the Shell: S.A.C. - The Laughing Man", releaseDate: "2005-09-23" });
  const gSss = mkRec({ media: "movie", tmdbId: 12141, imdbId: "tt0856797", title: "Ghost in the Shell: S.A.C. - Solid State Society", releaseDate: "2006-09-01" });
  const gSac2045Tv = mkRec({ media: "tv", tmdbId: 84669, imdbId: "tt9466298", title: "Ghost in the Shell: SAC_2045", releaseDate: "2020-04-23" });
  const gSac2045Sw = mkRec({ media: "movie", tmdbId: 850215, imdbId: "tt15392166", title: "Ghost in the Shell: SAC_2045 - Sustainable War", releaseDate: "2021-11-12" });
  const gArise2 = mkRec({ media: "movie", tmdbId: 256687, imdbId: "tt3017864", title: "Ghost in the Shell: Arise - Border 2", releaseDate: "2013-11-30" });
  const gArise4 = mkRec({ media: "movie", tmdbId: 280871, imdbId: "tt4016942", title: "Ghost in the Shell: Arise - Border 4", releaseDate: "2014-09-06" });
  const gAriseAa = mkRec({ media: "tv", tmdbId: 62070, imdbId: "tt4508686", title: "Ghost in the Shell Arise: Alternative Architecture", releaseDate: "2015-04-05" });
  const gNew = mkRec({ media: "movie", tmdbId: 325173, imdbId: "tt4337072", title: "Ghost in the Shell: The New Movie", releaseDate: "2015-06-20" });

  // Crossover test (real Lupin III + Detective Conan + Cyborg 009 + Devilman topology):
  // Fribb folds 6115 (Lupin vs Conan Special) into Detective Conan's tv:30983!
  const conan = mkRec({ media: "tv", tmdbId: 30983, imdbId: "tt0131179", title: "Detective Conan", releaseDate: "1996-01-08" });
  const lupin = mkRec({ media: "tv", tmdbId: 31572, imdbId: "tt0159175", title: "Lupin III", releaseDate: "1971-10-24" });
  const lvcMov = mkRec({ media: "movie", tmdbId: 196608, imdbId: "tt3335192", title: "Lupin III vs. Detective Conan: The Movie", releaseDate: "2013-12-07" });
  const cyborg = mkRec({ media: "tv", tmdbId: 131647, imdbId: "tt0188327", title: "Cyborg 009", releaseDate: "1968-04-05" });
  const devilman = mkRec({ media: "tv", tmdbId: 68586, imdbId: "tt0288355", title: "Devilman", releaseDate: "1972-07-08" });
  const cvd = mkRec({ media: "tv", tmdbId: 220519, imdbId: "tt5675016", title: "Cyborg 009 vs Devilman", releaseDate: "2015-10-17" });

  // Real Fribb shape: 17187 (Arise Border 1) is ABSENT; 1566/2449 fold into tv:1095; 6115 folds into tv:30983
  const fribbMap = new Map([
    [43, { media: "movie", tmdbId: null, imdbId: "tt0113568" }],
    [468, { media: "movie", tmdbId: null, imdbId: "tt0347246" }],
    [4672, { media: "movie", tmdbId: null, imdbId: "tt1260502" }],
    [467, { media: "tv", tmdbId: 1095, imdbId: "tt0346314" }],
    [2449, { media: "tv", tmdbId: 1095, imdbId: "tt1024215" }],
    [1566, { media: "tv", tmdbId: 1095, imdbId: "tt0856797" }],
    [21056, { media: "tv", tmdbId: 62070, imdbId: "tt4508686" }],
    [21057, { media: "movie", tmdbId: null, imdbId: "tt4337072" }],
    [235, { media: "tv", tmdbId: 30983, imdbId: "tt0131179" }],
    [1412, { media: "tv", tmdbId: 31572, imdbId: "tt0159175" }],
    [6115, { media: "tv", tmdbId: 30983, imdbId: "tt1397219" }],
    [8097, { media: "tv", tmdbId: 30983, imdbId: "tt1577867" }], // real Fribb mis-filing: Lupin: The Last Job under Conan's tv:30983!
    [18429, { media: "movie", tmdbId: null, imdbId: "tt3335192" }],
    [4690, { media: "tv", tmdbId: 131647, imdbId: "tt0188327" }],
    [2252, { media: "tv", tmdbId: 68586, imdbId: "tt0288355" }],
    [21231, { media: "tv", tmdbId: 220519, imdbId: "tt5675016" }],
    // Connected spin-off series (Railgun S1+S2 -> PARENT Index): must NOT be treated as foreign-folded!
    [4654, { media: "tv", tmdbId: 31100, imdbId: "tt1311001" }],
    [6213, { media: "tv", tmdbId: 31101, imdbId: "tt1311002" }],
    [16049, { media: "tv", tmdbId: 31101, imdbId: "tt1311002" }],
    // Multi-season spin-off whose seasons share the same Fribb IMDb ID with no direct edge between them
    // (like Nijiyon Animation S1+S2 inside Love Live!): must NOT be treated as foreign-folded!
    [91001, { media: "tv", tmdbId: 91100, imdbId: "tt9110001" }],
    [91002, { media: "tv", tmdbId: 91101, imdbId: "tt9110002" }],
    [91003, { media: "tv", tmdbId: 91101, imdbId: "tt9110002" }],
  ]);
  const alRollup = buildAnimeRollups([
    { id: 43, format: "MOVIE", meanScore: 81, popularity: 200000, relations: { edges: [
      { relationType: "SEQUEL", node: { id: 468, type: "ANIME" } },
      { relationType: "ALTERNATIVE", node: { id: 4672, type: "ANIME" } },
      { relationType: "ALTERNATIVE", node: { id: 467, type: "ANIME" } },
      { relationType: "ALTERNATIVE", node: { id: 17187, type: "ANIME" } }, // unmapped bridge!
    ] } },
    { id: 467, format: "TV", meanScore: 84, popularity: 180000, relations: { edges: [
      { relationType: "SUMMARY", node: { id: 2449, type: "ANIME" } },
      { relationType: "SEQUEL", node: { id: 1566, type: "ANIME" } },
    ] } },
    { id: 21056, format: "TV", meanScore: 73, popularity: 30000, relations: { edges: [
      { relationType: "ALTERNATIVE", node: { id: 17187, type: "ANIME" } }, // unmapped bridge!
      { relationType: "SEQUEL", node: { id: 21057, type: "ANIME" } },
    ] } },
    { id: 21057, format: "MOVIE", meanScore: 74, popularity: 25000, relations: { edges: [{ relationType: "PREQUEL", node: { id: 21056, type: "ANIME" } }] } },
    { id: 468, format: "MOVIE", meanScore: 78, popularity: 80000, relations: { edges: [] } },
    { id: 4672, format: "MOVIE", meanScore: 77, popularity: 50000, relations: { edges: [{ relationType: "ALTERNATIVE", node: { id: 43, type: "ANIME" } }] } },
    { id: 2449, format: "OVA", meanScore: 75, popularity: 20000, relations: { edges: [] } },
    { id: 1566, format: "SPECIAL", meanScore: 80, popularity: 50000, relations: { edges: [] } },
    // Crossovers + Fribb mis-filed 8097 (Lupin: The Last Job folded into Conan tv:30983 with only PARENT=1412):
    { id: 235, format: "TV", meanScore: 81, popularity: 150000, relations: { edges: [{ relationType: "SIDE_STORY", node: { id: 6115, type: "ANIME" } }, { relationType: "SIDE_STORY", node: { id: 18429, type: "ANIME" } }] } },
    { id: 1412, format: "TV", meanScore: 76, popularity: 90000, relations: { edges: [{ relationType: "SIDE_STORY", node: { id: 6115, type: "ANIME" } }, { relationType: "SIDE_STORY", node: { id: 18429, type: "ANIME" } }, { relationType: "SIDE_STORY", node: { id: 8097, type: "ANIME" } }] } },
    { id: 6115, format: "SPECIAL", meanScore: 74, popularity: 20000, relations: { edges: [{ relationType: "PARENT", node: { id: 235, type: "ANIME" } }, { relationType: "PARENT", node: { id: 1412, type: "ANIME" } }, { relationType: "SEQUEL", node: { id: 18429, type: "ANIME" } }] } },
    { id: 8097, format: "SPECIAL", meanScore: 67, popularity: 5000, relations: { edges: [{ relationType: "PARENT", node: { id: 1412, type: "ANIME" } }] } },
    { id: 18429, format: "MOVIE", meanScore: 77, popularity: 25000, relations: { edges: [{ relationType: "PARENT", node: { id: 235, type: "ANIME" } }, { relationType: "PARENT", node: { id: 1412, type: "ANIME" } }, { relationType: "PREQUEL", node: { id: 6115, type: "ANIME" } }] } },
    { id: 4690, format: "TV", meanScore: 71, popularity: 15000, relations: { edges: [{ relationType: "SPIN_OFF", node: { id: 21231, type: "ANIME" } }] } },
    { id: 2252, format: "TV", meanScore: 70, popularity: 20000, relations: { edges: [{ relationType: "SPIN_OFF", node: { id: 21231, type: "ANIME" } }] } },
    { id: 21231, format: "OVA", meanScore: 68, popularity: 10000, relations: { edges: [{ relationType: "PARENT", node: { id: 4690, type: "ANIME" } }, { relationType: "PARENT", node: { id: 2252, type: "ANIME" } }] } },
    // Legitimate connected multi-season spin-off (Railgun S1 <-> S2, PARENT -> Index):
    { id: 4654, format: "TV", meanScore: 73, popularity: 100000, relations: { edges: [{ relationType: "SIDE_STORY", node: { id: 6213, type: "ANIME" } }] } },
    { id: 6213, format: "TV", meanScore: 76, popularity: 95000, relations: { edges: [{ relationType: "PARENT", node: { id: 4654, type: "ANIME" } }, { relationType: "SEQUEL", node: { id: 16049, type: "ANIME" } }] } },
    { id: 16049, format: "TV", meanScore: 79, popularity: 90000, relations: { edges: [{ relationType: "PREQUEL", node: { id: 6213, type: "ANIME" } }] } },
    // Unlinked same-IMDb multi-season spin-off (like Nijiyon Animation S1+S2 -> PARENT Love Live!):
    { id: 91001, format: "TV", meanScore: 75, popularity: 50000, relations: { edges: [{ relationType: "SPIN_OFF", node: { id: 91002, type: "ANIME" } }] } },
    { id: 91002, format: "TV", meanScore: 72, popularity: 20000, relations: { edges: [{ relationType: "PARENT", node: { id: 91001, type: "ANIME" } }] } },
    { id: 91003, format: "TV", meanScore: 73, popularity: 18000, relations: { edges: [] } },
  ], fribbMap);
  const g1995Roll = alRollup.byImdb.get("tt0113568");
  assert.ok(g1995Roll.relations.every((r) => ["prequel", "sequel", "spin_off", "side_story"].includes(r.rel)), "D1 relations stay strictly schema-safe");
  assert.ok(g1995Roll.franchiseRelations.some((r) => r.rel === "alternative" && r.targetImdbId === "tt4508686"), "unmapped AniList 17187 bridges 1995 <-> Arise AA");
  assert.equal(alRollup.byImdb.get("tt0131179").franchiseRelations.length, 0, "Detective Conan must not bridge through 6115 or Fribb-misfolded 8097");
  assert.equal(alRollup.byImdb.get("tt0159175").franchiseRelations.length, 0, "Lupin III must not bridge to Conan through 6115 or Fribb-misfolded 8097");
  assert.equal(alRollup.byImdb.get("tt0188327").franchiseRelations.length, 0, "Cyborg 009 must not bridge through Cyborg 009 vs Devilman");
  assert.ok(alRollup.byImdb.get("tt1311001").franchiseRelations.some((r) => r.targetImdbId === "tt1311002"), "connected multi-season spin-off Railgun stays linked to Index");
  assert.ok(alRollup.byImdb.get("tt9110001").franchiseRelations.some((r) => r.targetImdbId === "tt9110002"), "unlinked same-IMDb multi-season spin-off stays linked to parent (M1 regression)");

  // 2. Wikidata P8345:
  //    - Star Wars unifies movies + TV series, ignores non-catalog episode tt9999999, keeps Spaceballs unaligned
  //    - Walking Dead leftovers (Talking Dead + webisode) MUST be skipped because TVDB owns the main Walking Dead franchise!
  //    - Marvel Cinematic Universe MUST be skipped by universe umbrella filter!
  //    - Mega-universe (46 catalog items > 45 cap) MUST be skipped so tight sub-collection stays intact!
  const sw1 = mkRec({ media: "movie", tmdbId: 11, imdbId: "tt0076759", title: "Star Wars", releaseDate: "1977-05-25" });
  const sw2 = mkRec({ media: "movie", tmdbId: 1891, imdbId: "tt0080684", title: "The Empire Strikes Back", releaseDate: "1980-05-21" });
  const mando = mkRec({ media: "tv", tmdbId: 82856, imdbId: "tt8111088", title: "The Mandalorian", releaseDate: "2019-11-12" });
  const andor = mkRec({ media: "tv", tmdbId: 83867, imdbId: "tt9253284", title: "Andor", releaseDate: "2022-09-21" });
  const crossA = mkRec({ media: "movie", tmdbId: 99101, imdbId: "tt9910101", title: "Spaceballs", releaseDate: "1987-06-24" });
  const crossB = mkRec({ media: "movie", tmdbId: 99102, imdbId: "tt9910102", title: "Spaceballs 2", releaseDate: "2027-01-01" });
  const twdMain = mkRec({ media: "tv", tmdbId: 1402, imdbId: "tt1520211", title: "The Walking Dead", releaseDate: "2010-10-31" });
  const twdFear = mkRec({ media: "tv", tmdbId: 62286, imdbId: "tt3743822", title: "Fear the Walking Dead", releaseDate: "2015-08-23" });
  const twdTalk = mkRec({ media: "tv", tmdbId: 41664, imdbId: "tt2070360", title: "Talking Dead", releaseDate: "2011-10-16" });
  const twdWeb = mkRec({ media: "tv", tmdbId: 99103, imdbId: "tt2113075", title: "The Walking Dead: Torn Apart", releaseDate: "2011-10-03" });
  const mcuTv1 = mkRec({ media: "tv", tmdbId: 1403, imdbId: "tt2364582", title: "Agents of S.H.I.E.L.D.", releaseDate: "2013-09-24" });
  const mcuTv2 = mkRec({ media: "tv", tmdbId: 61550, imdbId: "tt3475734", title: "Agent Carter", releaseDate: "2015-01-06" });
  const motu1 = mkRec({ media: "tv", tmdbId: 51971, imdbId: "tt0126158", title: "He-Man and the Masters of the Universe", releaseDate: "1983-09-05" });
  const motu2 = mkRec({ media: "tv", tmdbId: 51972, imdbId: "tt10826054", title: "Masters of the Universe: Revelation", releaseDate: "2021-07-23" });

  // Partially-locked TMDB collection (film C claimed by override -> A & B must NOT be split into ani/wd)
  const lockA = mkRec({ media: "movie", tmdbId: 77101, imdbId: "tt7710101", title: "Locked A", releaseDate: "2018-01-01" });
  const lockB = mkRec({ media: "movie", tmdbId: 77102, imdbId: "tt7710102", title: "Locked B", releaseDate: "2019-01-01" });
  const lockC = mkRec({ media: "movie", tmdbId: 77103, imdbId: "tt7710103", title: "Locked C", releaseDate: "2020-01-01" });
  const lockOther = mkRec({ media: "movie", tmdbId: 77104, imdbId: "tt7710104", title: "Locked D", releaseDate: "2021-01-01" });

  // 100-cap AniList stub preservation: 100-item anime chain touching a 2-film TMDB collection with a 0-vote upcoming stub ->
  // stub does NOT fit inside 100 cap so tmdb_col:capstub must NOT be absorbed (upcoming stub stays reachable!)
  const capAnime = [];
  for (let i = 0; i < 102; i++) {
    capAnime.push(mkRec({
      media: "tv",
      tmdbId: 87000 + i,
      imdbId: `tt870${String(i).padStart(4, "0")}`,
      title: `Cap Anime ${i + 1}`,
      releaseDate: `${1920 + i}-01-01`,
    }));
  }

  const megaItems = [];
  for (let i = 0; i < 46; i++) {
    megaItems.push(mkRec({
      media: "movie",
      tmdbId: 88000 + i,
      imdbId: `tt880${String(i).padStart(4, "0")}`,
      title: `Mega Hero ${i + 1}`,
      releaseDate: `${2000 + (i % 25)}-05-01`,
    }));
  }

  const all = [
    g1995, gInno, g20, gSac, gLm, gSss, gSac2045Tv, gSac2045Sw, gArise2, gArise4, gAriseAa, gNew,
    conan, lupin, lvcMov, cyborg, devilman, cvd,
    sw1, sw2, mando, andor, crossA, crossB,
    twdMain, twdFear, twdTalk, twdWeb, mcuTv1, mcuTv2, motu1, motu2,
    lockA, lockB, lockC, lockOther,
    ...capAnime, ...megaItems,
  ];
  const recordsByPk = new Map(all.map((r) => [r.pk, r]));
  const recordsByImdb = new Map(all.map((r) => [r.imdb_id, r]));
  const pendingAnimeRelations = [];
  for (const r of [g1995, gInno, g20, gSac, gAriseAa, gNew, conan, lupin, lvcMov, cyborg, devilman, cvd]) {
    const roll = alRollup.byTmdb.get(`${r.media}:${r.tmdb_id}`) || alRollup.byImdb.get(r.imdb_id);
    if (roll && (roll.relations.length || roll.franchiseRelations.length)) {
      pendingAnimeRelations.push({ fromPk: r.pk, relations: roll.relations, franchiseRelations: roll.franchiseRelations });
    }
  }
  // Link lockA <-> lockB via AniList to verify partially-locked tmdb_col is never split
  pendingAnimeRelations.push({ fromPk: lockA.pk, relations: [{ rel: "sequel", targetMedia: "movie", targetTmdbId: 77102, targetImdbId: "tt7710102" }] });
  // Link 102 capAnime items in a chain
  for (let i = 0; i < capAnime.length - 1; i++) {
    pendingAnimeRelations.push({
      fromPk: capAnime[i].pk,
      relations: [{ rel: "sequel", targetMedia: "tv", targetTmdbId: capAnime[i + 1].tmdb_id, targetImdbId: capAnime[i + 1].imdb_id }],
    });
  }

  // Test Wikidata fixture loader + timeout `franchisesFailed` flag
  const wdTmp = mkdtempSync(join(tmpdir(), "vera-wd-fr-"));
  let wdLoaded;
  try {
    const wdPath = join(wdTmp, "wikidata.json");
    writeFileSync(wdPath, JSON.stringify({
      awards: {},
      sources: {},
      franchises: [
        { qid: "Q462", name: "Star Wars", imdbIds: ["tt0076759", "tt0080684", "tt8111088", "tt9253284", "tt9910101", "tt9999999"] },
        { qid: "Q99999", name: "Q99999", imdbIds: ["tt0076759", "tt8111088"] },
        { qid: "Q642878", name: "Marvel Cinematic Universe", imdbIds: ["tt2364582", "tt3475734"] },
        { qid: "Q116545465", name: "DC Universe", imdbIds: ["tt2364582", "tt3475734"] },
        { qid: "Q519710", name: "Masters of the Universe", imdbIds: ["tt0126158", "tt10826054"] },
        { qid: "Q232737", name: "The Walking Dead", imdbIds: ["tt1520211", "tt3743822", "tt2070360", "tt2113075"] },
        { qid: "Q888888", name: "Mega Heroes", imdbIds: megaItems.map((m) => m.imdb_id) },
      ],
    }));
    wdLoaded = await loadWikidataEnrichment({ fixturePath: wdPath });
  } finally {
    rmSync(wdTmp, { recursive: true, force: true });
  }
  assert.equal(wdLoaded.franchisesFailed, false);
  assert.equal(wdLoaded.franchisesByQid.has("Q99999"), false, "Q-code unnamed Wikidata franchise dropped");
  const wdTimeout = await loadWikidataEnrichment({ fetchFn: async () => new Response("error", { status: 503 }), paceMs: 0 });
  assert.equal(wdTimeout.franchisesFailed, true, "SPARQL outage must set franchisesFailed=true so build preserves prior wd: shards");
  const wdEmpty200 = await loadWikidataEnrichment({ fetchFn: async () => new Response(JSON.stringify({ results: { bindings: [] } }), { status: 200 }), paceMs: 0 });
  assert.equal(wdEmpty200.franchisesFailed, true, "empty HTTP 200 Wikidata reply must set franchisesFailed=true");

  const defaultOverrides = loadFranchiseOverrides(DEFAULT_OVERRIDES_PATH);
  const built = await buildCanonicalFranchises({
    recordsByPk,
    recordsByImdb,
    tmdbCollections: new Map([
      ["tmdb_col:23026", { name: "Ghost in the Shell Collection", items: [g1995, gInno] }],
      ["tmdb_col:196753", {
        name: "Ghost in the Shell: Arise Collection",
        items: [gArise2, gArise4, gNew],
        extraParts: [{ media: "movie", imdbId: "tt2636124", name: "Ghost in the Shell: Arise - Border 1", releaseDate: "2013-06-22", posterPath: "/b1.jpg" }],
      }],
      ["tmdb_col:443996", { name: "Ghost in the Shell: Stand Alone Complex Collection", items: [gLm, gSss, gSac2045Sw] }],
      ["tmdb_col:10", { name: "Star Wars Collection", items: [sw1, sw2] }],
      ["tmdb_col:991", { name: "Spaceballs Collection", items: [crossA, crossB] }],
      ["tmdb_col:880", { name: "Mega Hero Sub-Trilogy", items: [megaItems[0], megaItems[1]] }],
      ["tmdb_col:locked", { name: "Locked Trilogy", items: [lockA, lockB, lockC] }],
      ["tmdb_col:capstub", {
        name: "Cap Anime Movies",
        items: [capAnime[0], capAnime[1]],
        extraParts: [{ media: "movie", imdbId: "tt8799999", name: "Cap Anime Upcoming", releaseDate: "2028-01-01", posterPath: "/up.jpg" }],
      }],
    ]),
    tvdbFranchises: [
      {
        listId: 70,
        collectionId: "tvdb:70",
        name: "The Walking Dead Franchise",
        isOfficial: true,
        entities: [
          { media: "tv", imdbId: "tt1520211", name: "The Walking Dead", releaseDate: "2010-10-31" },
          { media: "tv", imdbId: "tt3743822", name: "Fear the Walking Dead", releaseDate: "2015-08-23" },
        ],
      },
    ],
    overrides: {
      supplements: [
        ...defaultOverrides.supplements,
        // Deferred supplement trying to add a title already owned by another franchise (`twdMain` in `tvdb:70`) must be skipped
        { slug: "dup-skip", matchImdb: "tt0346314", addImdbs: [{ imdbId: "tt1520211", media: "tv", name: "The Walking Dead" }] },
      ],
      franchises: [
        ...defaultOverrides.franchises,
        { id: "vera:lock-c", name: "Lock C Override", items: [{ imdbId: "tt7710103", media: "movie" }, { imdbId: "tt7710104", media: "movie" }] },
      ],
    },
    pendingAnimeRelations,
    wikidataFranchises: wdLoaded.franchisesByQid,
    tmdbClient: { async findByImdb() { return null; }, async fetchDetail() { return null; } },
  });

  // 1. Ghost in the Shell: ALL 13 titles (12 D1 + 0-vote Arise Border 1 stub!) unified symmetrically into `ani:tt0113568`
  const gitsBlob = built.franchiseBlobs.get("ani:tt0113568");
  assert.ok(gitsBlob, "unified Ghost in the Shell franchise must exist");
  assert.equal(gitsBlob.items.length, 13, "all 12 D1 titles + 0-vote Arise Border 1 stub unified");
  assert.ok(gitsBlob.items.some((x) => x.imdbId === "tt2636124" && x.stub === true), "Arise Border 1 stub preserved inside ani:tt0113568");
  assert.ok(gitsBlob.items.some((x) => x.imdbId === "tt4016942"), "Arise Border 4 unified with 1995");
  assert.ok(gitsBlob.items.some((x) => x.imdbId === "tt9466298"), "SAC_2045 attached via deferred supplement");
  assert.deepEqual([...gitsBlob.aliases].sort(), ["tmdb_col:196753", "tmdb_col:23026", "tmdb_col:443996"]);
  for (const tcid of ["tmdb_col:23026", "tmdb_col:196753", "tmdb_col:443996"]) {
    assert.equal(built.franchiseBlobs.has(tcid), false, `absorbed ${tcid} must not emit duplicate silo blob`);
    assert.equal(built.franchiseByTitleBlobs.get(tcid), "ani:tt0113568");
  }
  for (const r of [g1995, gInno, g20, gSac, gLm, gSss, gSac2045Tv, gSac2045Sw, gArise2, gArise4, gAriseAa, gNew]) {
    assert.equal(r.collection_id, "ani:tt0113568", `${r.title} must share symmetric collection_id`);
    assert.equal(built.franchiseByTitleBlobs.get(r.imdb_id), "ani:tt0113568");
  }
  assert.equal(built.franchiseByTitleBlobs.get("tt2636124"), "ani:tt0113568");

  // 2. Crossovers stay cleanly isolated: Detective Conan, Lupin III, Cyborg 009, Devilman NEVER merge!
  assert.equal(conan.collection_id, null);
  assert.equal(lupin.collection_id, null);
  assert.equal(lvcMov.collection_id, null);
  assert.equal(cyborg.collection_id, null);
  assert.equal(devilman.collection_id, null);
  assert.equal(cvd.collection_id, null);

  // 3. Wikidata: Star Wars succeeds cleanly; Walking Dead leftovers & MCU universe umbrella are REJECTED!
  const swBlob = built.franchiseBlobs.get("wd:Q462");
  assert.ok(swBlob, "Star Wars Wikidata P8345 franchise must exist");
  assert.deepEqual(swBlob.items.map((x) => x.imdbId), ["tt0076759", "tt0080684", "tt8111088", "tt9253284"]);
  assert.deepEqual(swBlob.aliases, ["tmdb_col:10"]);
  assert.equal(crossA.collection_id, "tmdb_col:991", "unaligned Spaceballs stays in its own TMDB collection");
  assert.equal(built.franchiseBlobs.has("wd:Q232737"), false, "Walking Dead leftover scraps shelf must NOT be published");
  assert.equal(twdTalk.collection_id, null, "Talking Dead must not get a fake Walking Dead shelf");
  assert.equal(built.franchiseBlobs.has("wd:Q642878"), false, "MCU universe umbrella must NOT be published");
  assert.equal(built.franchiseBlobs.has("wd:Q116545465"), false, "thin DC Universe umbrella must NOT be published");
  assert.equal(mcuTv1.collection_id, null);
  assert.equal(gitsBlob.items.some((x) => x.imdbId === "tt1520211"), false, "deferred supplement must not duplicate a title already owned by tvdb:70");
  assert.equal(twdMain.collection_id, "tvdb:70");
  assert.equal(built.franchiseBlobs.has("wd:Q519710"), true, "Masters of the Universe must NOT be blocked by universe umbrella filter");
  assert.equal(motu1.collection_id, "wd:Q519710");
  assert.equal(motu2.collection_id, "wd:Q519710");
  assert.equal(built.franchiseBlobs.has("wd:Q888888"), false, "mega-universe > 45 catalog items must not swallow sub-series");
  assert.equal(megaItems[0].collection_id, "tmdb_col:880");

  // 4. Partially-locked tmdb_col:locked must NOT be split into a new ani: shelf
  assert.equal(lockA.collection_id, "tmdb_col:locked");
  assert.equal(lockB.collection_id, "tmdb_col:locked");
  assert.equal(lockC.collection_id, "vera:lock-c");

  // 5. 100-cap AniList stub preservation: tmdb_col:capstub was NOT absorbed because its stub didn't fit in 100
  assert.equal(built.franchiseBlobs.has("tmdb_col:capstub"), true, "tmdb_col:capstub kept intact so upcoming stub is not dropped");
  assert.equal(built.franchiseByTitleBlobs.get("tt8799999"), "tmdb_col:capstub", "upcoming stub remains reachable");

  // 6. Curated overrides include Game of Thrones
  const gotOv = defaultOverrides.franchises.find((f) => f.id === "vera:game-of-thrones");
  assert.ok(gotOv && gotOv.items.some((i) => i.imdbId === "tt0944947") && gotOv.items.some((i) => i.imdbId === "tt11198330") && gotOv.items.some((i) => i.imdbId === "tt27497448"));
});

test("Adult/NSFW anime detection: Fribb byMalId, fetchAnilistMedia idMal_in dedup, buildAnimeRollups isAdult", async () => {
  const tmp = mkdtempSync(join(tmpdir(), "vera-adult-anime-"));
  try {
    const fribbPath = join(tmp, "fribb.json");
    writeFileSync(fribbPath, JSON.stringify([
      { anilist_id: 1001, mal_id: 2001, type: "TV", imdb_id: ["tt1111111"], themoviedb_id: { tv: 1111 } },
      // Stripped anilist_id (like AniList isAdult=true entries in Fribb): indexed by mal_id ONLY, NOT in forceImdbIds!
      { mal_id: 40010, type: "TV", imdb_id: ["tt11441566"], themoviedb_id: { tv: 97001 } },
      { anilist_id: null, mal_id: 40750, type: "TV", imdb_id: ["tt13676532"], themoviedb_id: { tv: 97002 } },
      // Invalid / unmapped rows skipped cleanly
      { mal_id: 99999, type: "TV" },
      { type: "TV", imdb_id: ["tt9999999"], themoviedb_id: { tv: 99999 } },
    ]));

    const fribb = await loadFribbAnimeMap(fribbPath);
    assert.equal(fribb.byAnilistId.size, 1);
    assert.equal(fribb.byMalId.size, 2);
    assert.equal(fribb.forceImdbIds.has("tt1111111"), true);
    assert.equal(fribb.forceImdbIds.has("tt11441566"), true, "standalone byMalId adult rows enter forceImdbIds for D1 opt-in ingest");
    assert.equal(fribb.forceImdbIds.has("tt13676532"), true, "standalone byMalId adult rows enter forceImdbIds for D1 opt-in ingest");
    assert.deepEqual(fribb.byMalId.get(40010), {
      anilistId: null,
      media: "tv",
      imdbId: "tt11441566",
      tmdbId: 97001,
      tvdbId: null,
      malId: 40010,
    });

    // fetchAnilistMedia queries id_in for anilistIds and idMal_in for malIds, deduplicating by node.id
    const calls = [];
    const fetched = await fetchAnilistMedia({
      anilistIds: [1001],
      malIds: [2001, 40010, 40750],
      delayMs: 0,
      fetchFn: async (_url, init) => {
        const body = JSON.parse(init.body);
        calls.push(body);
        if (body.query.includes("id_in:")) {
          return {
            status: 200,
            ok: true,
            json: async () => ({
              data: {
                Page: {
                  media: [
                    { id: 1001, idMal: 2001, format: "TV", meanScore: 80, popularity: 50000, isAdult: false, genres: ["Action"], tags: [], studios: { nodes: [] }, relations: { edges: [] } },
                  ],
                },
              },
            }),
          };
        }
        assert.ok(body.query.includes("idMal_in:"), "malIds batch must query idMal_in");
        return {
          status: 200,
          ok: true,
          json: async () => ({
            data: {
              Page: {
                media: [
                  // Duplicate of id:1001 must be deduplicated!
                  { id: 1001, idMal: 2001, format: "TV", meanScore: 80, popularity: 50000, isAdult: false, genres: ["Action"], tags: [], studios: { nodes: [] }, relations: { edges: [] } },
                  // Flagged via isAdult: true
                  { id: 110270, idMal: 40010, format: "TV", meanScore: 73, popularity: 90000, isAdult: true, genres: ["Comedy", "Ecchi", "Fantasy"], tags: [], studios: { nodes: [] }, relations: { edges: [] } },
                  // Flagged via "Hentai" genre even if isAdult is false
                  { id: 113425, idMal: 40750, format: "TV", meanScore: 63, popularity: 110000, isAdult: false, genres: ["Hentai", "Fantasy"], tags: [], studios: { nodes: [] }, relations: { edges: [] } },
                ],
              },
            },
          }),
        };
      },
    });
    assert.equal(calls.length, 2);
    assert.deepEqual(fetched.map((x) => x.id), [1001, 110270, 113425], "duplicate AniList node id must be deduplicated");

    // buildAnimeRollups resolves byMalId fallback and rolls up isAdult=true from both season.isAdult and Hentai genre
    const rollups = buildAnimeRollups(fetched, fribb.byAnilistId, fribb.byMalId);
    const normal = rollups.byTmdb.get("tv:1111");
    assert.ok(normal);
    assert.equal(normal.isAdult, false);

    const isAdultHit = rollups.byTmdb.get("tv:97001");
    assert.ok(isAdultHit, "byMalId entry must resolve in buildAnimeRollups");
    assert.equal(isAdultHit.anilistId, 110270);
    assert.equal(isAdultHit.isAdult, true);
    assert.equal(rollups.byImdb.get("tt11441566").isAdult, true);

    const hentaiGenreHit = rollups.byTmdb.get("tv:97002");
    assert.ok(hentaiGenreHit, "byMalId entry with Hentai genre must resolve");
    assert.equal(hentaiGenreHit.anilistId, 113425);
    assert.equal(hentaiGenreHit.isAdult, true);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("assembleCatalogRecord adult detection: anime.isAdult, explicit anime-only tags, and daily prevRow.is_adult preservation", () => {
  const baseTmdb = {
    media: "tv",
    tmdbId: 50001,
    title: "Test Show",
    origTitle: "Test Show",
    year: 2021,
    genreIds: [16, 10751],
    ageRating: 8,
    isAdult: false,
    isAnime: true,
    tmdbR: 750,
    tmdbV: 500,
    tmdbPop: 25,
    keywords: [],
  };

  // (a) anime.isAdult sets is_adult=1, kids_blocked=1, kids_safe=0 even with TV-PG + Family genre
  const fromAnime = assembleCatalogRecord({
    tmdb: baseTmdb,
    anime: { anilistId: 110270, isAdult: true, anilistBlocked: true, alR: 730, alV: 90000, genres: ["Fantasy"], visibleTags: [] },
    nowMs: 1,
  }).rec;
  assert.equal(fromAnime.is_adult, 1);
  assert.equal(fromAnime.kids_blocked, 1);
  assert.equal(fromAnime.kids_safe, 0);

  // (b) Explicit anime adult tags flag anime (isAnime=true) across all 5 tags
  for (const tag of ["hentai", "ahegao", "public sex", "anal sex", "erotica"]) {
    const taggedAnime = assembleCatalogRecord({
      tmdb: { ...baseTmdb, tmdbId: 50010, keywords: [{ id: 999, name: tag }] },
      nowMs: 1,
    }).rec;
    assert.equal(taggedAnime.is_adult, 1, `anime with tag '${tag}' must be flagged is_adult=1`);
    assert.equal(taggedAnime.kids_blocked, 1);
    assert.equal(taggedAnime.kids_safe, 0);
  }

  // Non-anime with 'hentai' tag (e.g., French thriller) MUST NOT be flagged by anime-only tag rule
  const frenchThriller = assembleCatalogRecord({
    tmdb: {
      ...baseTmdb,
      media: "movie",
      tmdbId: 50020,
      title: "French Thriller",
      genreIds: [18, 53],
      isAnime: false,
      keywords: [{ id: 999, name: "hentai" }],
    },
    nowMs: 1,
  }).rec;
  assert.equal(frenchThriller.is_anime, 0);
  assert.equal(frenchThriller.is_adult, 0, "non-anime must not be flagged is_adult solely from explicit anime tags");

  // (c) Daily mode preserves prevRow.is_adult even when anime/imdb are omitted
  const dailyPreserved = assembleCatalogRecord({
    tmdb: { ...baseTmdb, tmdbId: 50030, isAdult: false, keywords: [] },
    prevRow: { is_adult: 1, is_anime: 1, kids_blocked: 1 },
    isDaily: true,
    nowMs: 2,
  }).rec;
  assert.equal(dailyPreserved.is_adult, 1, "daily mode must preserve prevRow.is_adult");
  assert.equal(dailyPreserved.kids_blocked, 1);
  assert.equal(dailyPreserved.kids_safe, 0);
});

test("delta audienceChanged & mustApply treat is_adult flip (0 -> 1) as non-deferrable", () => {
  const mk = (n, extra = {}) => stampRecordHashes(Object.assign(assembleCatalogRecord({
    tmdb: { media: "tv", tmdbId: n, title: `Anime ${n}`, origTitle: `Anime ${n}`, year: 2021, genreIds: [16],
      isAnime: true, tmdbR: 740, tmdbV: 500, tmdbPop: 20 },
    nowMs: 1,
  }).rec, extra));

  const v1 = [mk(701, { is_adult: 0, kids_blocked: 1, kids_safe: 0 }), mk(702, { is_adult: 0 })];
  const hashes = generateDeltaSql({ records: v1, catalogVersion: "ad1", builtAt: 1 }).nextHashes;

  // Title 701 only flips is_adult 0 -> 1 (kids_blocked & kids_safe already 1/0!); title 702 only changes overview.
  const v2 = [
    mk(701, { is_adult: 1, kids_blocked: 1, kids_safe: 0 }),
    mk(702, { is_adult: 0, overview: "Updated overview" }),
  ];
  v2[0].prev_audience = audienceSig(v1[0]);
  v2[1].prev_audience = audienceSig(v1[1]);

  assert.equal(audienceChanged(v2[0]), true, "is_adult 0 -> 1 must trigger audienceChanged");
  assert.equal(mustApply(v2[0]), true, "is_adult 0 -> 1 must trigger mustApply");
  assert.equal(audienceChanged(v2[1]), false);

  const d = generateDeltaSql({
    records: v2,
    prevHashes: hashes,
    catalogVersion: "ad2",
    builtAt: 2,
    maxRowsWritten: 10,
    prevChildRows: () => ({ tags: 0, people: 0, relations: 0, inRelations: 0 }),
  });
  assert.equal(d.stats.audienceChanges, 1);
  assert.equal(d.stats.fullUpserts, 1, "is_adult flip must be applied even when over D1 write budget");
  assert.deepEqual(d.deferredPks, [v2[1].pk], "only non-audience text change is deferred");
});

test("filterNeighborsForAudience default-hides isAdult, admits with includeAdult, and overrides under kidsSafe/maxAge", () => {
  const list = [
    { catalogId: "tv:1", isAdult: false, kidsBlocked: false, kidsSafe: true, unratedKidsSafe: true, ageRating: 8 },
    { catalogId: "tv:2", isAdult: false, kidsBlocked: true, kidsSafe: false, unratedKidsSafe: false, ageRating: 17 },
    // Adult item (even if stale/corrupted flags falsely claimed kidsSafe=true & ageRating=0, isAdult MUST fail closed!)
    { catalogId: "tv:3", isAdult: true, kidsBlocked: false, kidsSafe: true, unratedKidsSafe: true, ageRating: 0 },
  ];

  // Default: hides isAdult
  assert.deepEqual(filterNeighborsForAudience(list).map((x) => x.catalogId), ["tv:1", "tv:2"]);
  // Explicit includeAdult: true on unrestricted viewer admits isAdult
  assert.deepEqual(filterNeighborsForAudience(list, { includeAdult: true }).map((x) => x.catalogId), ["tv:1", "tv:2", "tv:3"]);
  // kidsSafe overrides includeAdult: true and rejects isAdult
  assert.deepEqual(filterNeighborsForAudience(list, { kidsSafe: true, includeAdult: true }).map((x) => x.catalogId), ["tv:1"]);
  // maxAge overrides includeAdult: true and rejects isAdult
  assert.deepEqual(filterNeighborsForAudience(list, { maxAge: 18, includeAdult: true }).map((x) => x.catalogId), ["tv:1"]);
});

test("Round 1 review regressions: mal_id-only OVA never poisons normal parent, spoiler/low-rank/over-15 explicit tags flag adult, and franchise roster carries isAdult", async () => {
  const tmp = mkdtempSync(join(tmpdir(), "vera-adult-r1-"));
  try {
    // 1. Live-Fribb collision guard: mal_id-only adult OVA sharing a normal series's TMDB ID OR IMDb ID MUST NOT join byMalId or poison the parent
    const fribbPath = join(tmp, "fribb-collision.json");
    writeFileSync(fribbPath, JSON.stringify([
      { type: "TV", anilist_id: 3455, mal_id: 3455, imdb_id: ["tt1216222"], themoviedb_id: { tv: 34742 } },
      { type: "OVA", mal_id: 35000, imdb_id: ["tt1216222"], themoviedb_id: { tv: 34742 } },
      { type: "OVA", mal_id: 35001, imdb_id: ["tt1216222"] }, // IMDb-only row sharing a normal TMDB-keyed group's imdbId
      { type: "TV", mal_id: 40010, imdb_id: ["tt11595706"], themoviedb_id: { tv: 96444 } },
    ]));
    const fribb = await loadFribbAnimeMap(fribbPath);
    assert.equal(fribb.byMalId.has(35000), false, "mal_id-only OVA colliding with normal anilist_id group must be excluded from byMalId");
    assert.equal(fribb.byMalId.has(35001), false, "IMDb-only mal_id row colliding with normal TMDB-keyed group's imdbId must be excluded from byMalId");
    assert.equal(fribb.byMalId.has(40010), true, "standalone mal_id-only adult series without normal anilist_id seasons stays indexed");

    // Defense-in-depth in buildAnimeRollups even when caller passes colliding fribbByMalId directly (both TMDB-key and IMDb-only)
    const collidingByMal = new Map([
      [35000, { anilistId: null, media: "tv", imdbId: "tt1216222", tmdbId: 34742, tvdbId: null, malId: 35000 }],
      [35001, { anilistId: null, media: "tv", imdbId: "tt1216222", tmdbId: null, tvdbId: null, malId: 35001 }],
    ]);
    const rollups = buildAnimeRollups([
      { id: 3455, idMal: 3455, format: "TV", meanScore: 70, popularity: 120000, isAdult: false, genres: ["Comedy", "Ecchi"], tags: [], studios: { nodes: [] }, relations: { edges: [] } },
      { id: 999350, idMal: 35000, format: "OVA", meanScore: 60, popularity: 5000, isAdult: true, genres: ["Hentai"], tags: [], studios: { nodes: [] }, relations: { edges: [] } },
      { id: 999351, idMal: 35001, format: "OVA", meanScore: 60, popularity: 4000, isAdult: true, genres: ["Hentai"], tags: [], studios: { nodes: [] }, relations: { edges: [] } },
    ], fribb.byAnilistId, collidingByMal);
    const parent = rollups.byTmdb.get("tv:34742");
    assert.ok(parent);
    assert.equal(parent.isAdult, false, "normal parent series must never inherit isAdult from colliding mal_id-only OVA");
    assert.ok(!parent.genres.includes("Hentai"));
    const byImdbParent = rollups.byImdb.get("tt1216222");
    assert.ok(byImdbParent);
    assert.equal(byImdbParent.tmdbId, 34742, "IMDb-only mal_id collision must never overwrite byImdb with null tmdbId");
    assert.equal(byImdbParent.isAdult, false, "IMDb-only mal_id collision must never mark byImdb adult");

    // 2. Spoiler/low-rank explicit AniList tag sets isAdult & anilistBlocked while staying out of visibleTags
    const spoilerRollup = rollupAnimeSeasons([
      { id: 777, scoreMilli: 750, votes: 20000, isAdult: false, genres: ["Drama"], tags: [{ name: "Ahegao", rank: 40, isSpoiler: true }] },
    ]);
    assert.equal(spoilerRollup.isAdult, true);
    assert.equal(spoilerRollup.anilistBlocked, true);
    assert.deepEqual(spoilerRollup.visibleTags, []);

    // TMDB explicit keyword beyond the 15-tag display cap still sets is_adult=1 on anime
    const manyKeywords = Array.from({ length: 18 }, (_, i) => ({ id: 100 + i, name: `aaa_kw_${String(i).padStart(2, "0")}` }));
    manyKeywords.push({ id: 9999, name: "zzzz_not_used" }, { id: 9998, name: "erotica" });
    const crowded = assembleCatalogRecord({
      tmdb: {
        media: "tv", tmdbId: 55001, title: "Crowded Keywords Anime", origTitle: "Crowded Keywords Anime",
        year: 2025, genreIds: [16], isAnime: true, isAdult: false, tmdbR: 700, tmdbV: 100, tmdbPop: 10,
        keywords: manyKeywords,
      },
      nowMs: 1,
    }).rec;
    assert.equal(crowded.is_adult, 1, "explicit TMDB keyword beyond 15-tag display cap must still flag anime adult");
    assert.equal(crowded.kids_blocked, 1);

    // 3. Canonical franchise R2 roster items explicitly stamp isAdult (1 for adult, 0 for normal)
    const normalRec = assembleCatalogRecord({
      tmdb: { media: "movie", tmdbId: 66001, imdbId: "tt6600001", title: "Normal Entry", origTitle: "Normal Entry", year: 2020, releaseDate: "2020-01-01", genreIds: [16], isAnime: true, isAdult: false, tmdbR: 750, tmdbV: 300, tmdbPop: 10 },
      nowMs: 1,
    }).rec;
    const adultRec = assembleCatalogRecord({
      tmdb: { media: "movie", tmdbId: 66002, imdbId: "tt6600002", title: "Adult Entry", origTitle: "Adult Entry", year: 2022, releaseDate: "2022-01-01", genreIds: [16], isAnime: true, isAdult: true, tmdbR: 700, tmdbV: 200, tmdbPop: 10 },
      nowMs: 1,
    }).rec;
    const recordsByPk = new Map([[normalRec.pk, normalRec], [adultRec.pk, adultRec]]);
    const recordsByImdb = new Map([[normalRec.imdb_id, normalRec], [adultRec.imdb_id, adultRec]]);
    const built = await buildCanonicalFranchises({
      recordsByPk,
      recordsByImdb,
      tmdbCollections: new Map([["tmdb_col:66000", { name: "Test Col", items: [normalRec, adultRec] }]]),
      tvdbFranchises: [],
      pendingAnimeRelations: [],
      wikidataFranchises: new Map(),
      overrides: { supplements: [], franchises: [] },
      tmdbClient: null,
      tmdbCache: null,
      nowMs: 1,
    });
    const fr = built.franchiseBlobs.get("tmdb_col:66000");
    assert.ok(fr);
    const byImdb = new Map(fr.items.map((x) => [x.imdbId, x]));
    assert.equal(byImdb.get("tt6600001").isAdult, 0);
    assert.equal(byImdb.get("tt6600002").isAdult, 1);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
