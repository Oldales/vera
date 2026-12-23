import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";

import worker, { clearWorkerCaches, sanitizeFtsQuery } from "../worker.js";
import { createD1Mock, createR2Mock } from "../d1-mock.mjs";
import { runCatalogBuild } from "../../catalog-builder/build.mjs";
import { shardOf, titlePk } from "../../catalog-shared/taxonomy.mjs";

function writeGzipTsv(path, lines) {
  writeFileSync(path, gzipSync(Buffer.from(lines.join("\n") + "\n", "utf8")));
}

async function createSeededWorkerEnv(tmpDir) {
  const fx = join(tmpDir, "fx");
  const out = join(tmpDir, "out");
  mkdirSync(fx, { recursive: true });

  writeGzipTsv(join(fx, "title.ratings.tsv.gz"), [
    "tconst\taverageRating\tnumVotes",
    "tt0068646\t9.2\t2000000",
    "tt9000001\t8.4\t18000",
    "tt9000002\t8.8\t45000",
    "tt9000003\t8.6\t32000",
    "tt9000004\t7.8\t9000",
    "tt9000005\t7.9\t25000",
    "tt9000006\t8.1\t50000",
    "tt9000007\t8.3\t60000",
    "tt9000008\t7.7\t12000",
    "tt0017136\t8.3\t185000",
    "tt9900001\t7.7\t1200",
    "tt9900002\t7.8\t1100",
    "tt9900003\t7.9\t1150",
    "tt9900004\t8.9\t1500",
    "tt9900005\t9.0\t1600",
    "tt9900006\t9.2\t2100",
  ]);
  writeGzipTsv(join(fx, "title.basics.tsv.gz"), [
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
  writeGzipTsv(join(fx, "title.episode.tsv.gz"), [
    "tconst\tparentTconst\tseasonNumber\tepisodeNumber",
    "tt9900001\ttt9000002\t1\t1",
    "tt9900002\ttt9000002\t1\t2",
    "tt9900003\ttt9000002\t1\t3",
    "tt9900004\ttt9000002\t2\t1",
    "tt9900005\ttt9000002\t2\t2",
    "tt9900006\ttt9000002\t2\t3",
  ]);
  writeFileSync(join(fx, "fribb.json"), JSON.stringify([
    { anilist_id: 5001, type: "TV", imdb_id: "tt9000003", themoviedb_id: 3003, thetvdb_id: 7003 },
    { anilist_id: 5003, type: "TV", imdb_id: "tt9000004", themoviedb_id: 3004 },
  ]));
  writeFileSync(join(fx, "anilist.json"), JSON.stringify([
    {
      id: 5001, format: "TV", meanScore: 87, popularity: 120000, isAdult: false,
      genres: ["Slice of Life", "Comedy"],
      tags: [{ name: "Iyashikei", rank: 95, isMediaSpoiler: false }],
      studios: { nodes: [{ name: "Kyoto Animation" }] },
      relations: { edges: [] },
    },
    {
      id: 5003, format: "TV", meanScore: 79, popularity: 40000, isAdult: false,
      genres: ["Sci-Fi", "Mecha"],
      tags: [{ name: "Gore", rank: 85, isMediaSpoiler: true }],
      studios: { nodes: [{ name: "Sunrise" }] },
      relations: { edges: [] },
    },
  ]));
  writeFileSync(join(fx, "tvmaze.json"), JSON.stringify([
    { id: 41002, externals: { imdb: "tt9000002" }, status: "Ended", averageRuntime: 50, genres: ["Drama", "Crime"], rating: { average: 8.5 }, network: { name: "HBO" } },
  ]));
  writeFileSync(join(fx, "tmdb.json"), JSON.stringify({
    "movie:238": {
      id: 238, title: "The Godfather", release_date: "1972-03-14", status: "Released", runtime: 175,
      original_language: "en", origin_country: ["US"], poster_path: "/gf.jpg", backdrop_path: "/gf_bg.jpg",
      overview: "Mafia patriarch.", adult: false, vote_average: 8.7, vote_count: 20000, popularity: 180,
      genres: [{ id: 18, name: "Drama" }, { id: 80, name: "Crime" }],
      keywords: { keywords: [{ id: 10051, name: "heist" }] },
      credits: { crew: [{ id: 1776, name: "Francis Ford Coppola", job: "Director" }], cast: [] },
      release_dates: { results: [{ iso_3166_1: "US", release_dates: [{ type: 3, release_date: "1972-03-14", certification: "R" }] }] },
      external_ids: { imdb_id: "tt0068646" },
    },
    "movie:1001": {
      id: 1001, title: "Quiet Lantern", release_date: "2021-05-10", status: "Released", runtime: 98,
      original_language: "fr", origin_country: ["FR"], poster_path: "/lantern.jpg", backdrop_path: "/lantern_bg.jpg",
      overview: "Cozy village story.", adult: false, vote_average: 8.2, vote_count: 420, popularity: 12,
      genres: [{ id: 18, name: "Drama" }, { id: 35, name: "Comedy" }],
      keywords: { keywords: [{ id: 240315, name: "cozy" }, { id: 10683, name: "coming of age" }] },
      credits: { crew: [{ id: 2, name: "Claire Director", job: "Director" }], cast: [] },
      production_companies: [{ id: 41077, name: "A24", origin_country: "US" }],
      release_dates: { results: [{ iso_3166_1: "US", release_dates: [{ type: 4, release_date: "2021-08-01", certification: "PG" }] }] },
      external_ids: { imdb_id: "tt9000001" },
    },
    "tv:2002": {
      id: 2002, name: "Signal Peak", first_air_date: "2022-04-01", status: "Ended", episode_run_time: [50], number_of_seasons: 2, number_of_episodes: 6,
      original_language: "en", origin_country: ["US"], poster_path: "/signal.jpg", backdrop_path: "/signal_bg.jpg",
      overview: "Neo-noir detective mystery.", adult: false, vote_average: 8.5, vote_count: 900, popularity: 55,
      genres: [{ id: 80, name: "Crime" }, { id: 9648, name: "Mystery" }, { id: 10759, name: "Action & Adventure" }],
      keywords: { results: [{ id: 703, name: "detective" }] },
      created_by: [{ id: 501, name: "Vince Showrunner" }],
      networks: [{ id: 2, name: "ABC", origin_country: "US" }, { id: 49, name: "HBO", origin_country: "US" }],
      content_ratings: { results: [{ iso_3166_1: "US", rating: "TV-MA" }] },
      external_ids: { imdb_id: "tt9000002", tvdb_id: 7002 },
    },
    "tv:3003": {
      id: 3003, name: "Tea & Clouds", first_air_date: "2023-01-10", status: "Ended", episode_run_time: [24], number_of_seasons: 2, number_of_episodes: 24,
      original_language: "ja", origin_country: ["JP"], poster_path: "/tea.jpg", backdrop_path: "/tea_bg.jpg",
      overview: "Gentle healing slice of life anime.", adult: false, vote_average: 8.4, vote_count: 300, popularity: 42,
      genres: [{ id: 16, name: "Animation" }, { id: 35, name: "Comedy" }, { id: 10751, name: "Family" }],
      keywords: { results: [{ id: 210024, name: "anime" }] },
      content_ratings: { results: [{ iso_3166_1: "US", rating: "TV-PG" }] },
      external_ids: { imdb_id: "tt9000003", tvdb_id: 7003 },
    },
    "tv:3004": {
      id: 3004, name: "Dark Mecha Unrated", first_air_date: "2020-07-01", status: "Ended", episode_run_time: [24], number_of_seasons: 1, number_of_episodes: 12,
      original_language: "ja", origin_country: ["JP"], poster_path: "/mecha.jpg", backdrop_path: "/mecha_bg.jpg",
      overview: "Unrated animated sci-fi mecha.", adult: false, vote_average: 7.6, vote_count: 180, popularity: 20,
      genres: [{ id: 16, name: "Animation" }, { id: 10765, name: "Sci-Fi & Fantasy" }],
      keywords: { results: [{ id: 14544, name: "robot" }] },
      content_ratings: { results: [] },
      external_ids: { imdb_id: "tt9000004" },
    },
    "movie:1005": {
      id: 1005, title: "Sunny Bear", release_date: "2019-06-15", status: "Released", runtime: 85,
      original_language: "en", origin_country: ["US"], poster_path: "/bear.jpg", backdrop_path: "/bear_bg.jpg",
      overview: "Cheerful family bear.", adult: false, vote_average: 7.7, vote_count: 600, popularity: 30,
      genres: [{ id: 16, name: "Animation" }, { id: 10751, name: "Family" }],
      keywords: { keywords: [] },
      release_dates: { results: [{ iso_3166_1: "US", release_dates: [{ type: 4, release_date: "2019-09-01", certification: "G" }] }] },
      external_ids: { imdb_id: "tt9000005" },
    },
    "movie:1006": {
      id: 1006, title: "Spider-Man: Dawn", release_date: "2018-07-04", status: "Released", runtime: 120,
      original_language: "en", origin_country: ["US"], poster_path: "/sm1.jpg", backdrop_path: "/sm1_bg.jpg",
      overview: "Hero begins.", adult: false, vote_average: 7.9, vote_count: 4500, popularity: 95,
      genres: [{ id: 28, name: "Action" }, { id: 12, name: "Adventure" }],
      keywords: { keywords: [{ id: 9715, name: "superhero" }] },
      belongs_to_collection: { id: 900, name: "Spider-Man Dawn Collection" },
      production_companies: [{ id: 2, name: "Walt Disney Pictures", origin_country: "US" }],
      release_dates: { results: [{ iso_3166_1: "US", release_dates: [{ type: 4, release_date: "2018-10-01", certification: "PG-13" }] }] },
      external_ids: { imdb_id: "tt9000006" },
    },
    "movie:1007": {
      id: 1007, title: "Spider-Man: Horizon", release_date: "2021-12-17", status: "Released", runtime: 130,
      original_language: "en", origin_country: ["US"], poster_path: "/sm2.jpg", backdrop_path: "/sm2_bg.jpg",
      overview: "Multiverse sequel.", adult: false, vote_average: 8.2, vote_count: 6200, popularity: 110,
      genres: [{ id: 28, name: "Action" }, { id: 12, name: "Adventure" }],
      keywords: { keywords: [{ id: 9715, name: "superhero" }, { id: 4379, name: "time travel" }] },
      belongs_to_collection: { id: 900, name: "Spider-Man Dawn Collection" },
      release_dates: { results: [{ iso_3166_1: "US", release_dates: [{ type: 4, release_date: "2022-03-15", certification: "PG-13" }] }] },
      external_ids: { imdb_id: "tt9000007" },
    },
    "movie:1008": {
      id: 1008, title: "Cinema Only Now", release_date: "2026-11-20", status: "Released", runtime: 115,
      original_language: "en", origin_country: ["US"], poster_path: "/cinema.jpg", backdrop_path: "/cinema_bg.jpg",
      overview: "Only in theaters right now.", adult: false, vote_average: 7.8, vote_count: 800, popularity: 150,
      genres: [{ id: 18, name: "Drama" }, { id: 53, name: "Thriller" }],
      keywords: { keywords: [] },
      release_dates: { results: [{ iso_3166_1: "US", release_dates: [{ type: 3, release_date: "2026-11-20", certification: "R" }] }] },
      external_ids: { imdb_id: "tt9000008" },
    },
    "movie:19": {
      id: 19, title: "Metropolis", release_date: "1927-01-10", status: "Released", runtime: 153,
      original_language: "de", origin_country: ["DE"], poster_path: "/metro.jpg", backdrop_path: "/metro_bg.jpg",
      overview: "Classic silent sci-fi.", adult: false, vote_average: 8.1, vote_count: 2700, popularity: 25,
      genres: [{ id: 18, name: "Drama" }, { id: 878, name: "Sci-Fi" }],
      keywords: { keywords: [{ id: 4565, name: "dystopia" }] },
      release_dates: { results: [{ iso_3166_1: "US", release_dates: [{ type: 3, release_date: "1927-03-06", certification: "NR" }] }] },
      external_ids: { imdb_id: "tt0017136" },
    },
  }));

  writeFileSync(join(fx, "wikidata.json"), JSON.stringify({
    awards: {
      tt0068646: ["oscar_winner", "golden_globe"],
      tt9000002: ["emmy_winner"],
    },
    sources: {
      tt0068646: "book",
      tt9000003: "manga",
    },
  }));

  const summary = await runCatalogBuild({
    mode: "full",
    fixtures: fx,
    out,
    nowMs: Date.parse("2026-12-11T12:00:00Z"),
  });

  // Load generated delta SQL into fresh D1 mock
  const DB = createD1Mock(":memory:");
  for (const chunkFile of summary.chunkFiles) {
    DB.execSql(readFileSync(chunkFile, "utf8"));
  }

  // Load ALL generated R2 shards (episodes, franchises, and real precomputed neighbors!)
  const r2Init = {};
  for (const prefix of ["episodes", "franchises", "neighbors"]) {
    const pDir = join(out, "r2", prefix);
    for (const f of readdirSync(pDir)) {
      r2Init[`${prefix}/${f}`] = readFileSync(join(pDir, f), "utf8");
    }
  }
  const BLOBS = createR2Mock(r2Init);

  return { DB, BLOBS };
}

async function getJson(path, env, { origin = "https://vera-web-cxg.pages.dev" } = {}) {
  const req = new Request(`https://catalog.example${path}`, {
    method: "GET",
    headers: origin ? { Origin: origin } : {},
  });
  const res = await worker.fetch(req, env);
  return { status: res.status, headers: res.headers, body: await res.json() };
}

test("sanitizeFtsQuery safely quotes punctuation, hyphens, CJK, and strips FTS5 operators", () => {
  assert.equal(sanitizeFtsQuery("spider-man OR NOT c++"), '"spider" "man"');
  assert.equal(sanitizeFtsQuery("鬼"), '"鬼"');
  assert.equal(sanitizeFtsQuery("   "), "");
});

test("Catalog Worker end-to-end: CORS isolation, filters, kids/maxAge, digitalOnly, namespaces, R2 & vibe fallback", async () => {
  const tmp = mkdtempSync(join(tmpdir(), "vera-cat-worker-"));
  clearWorkerCaches();
  let env;
  try {
    env = await createSeededWorkerEnv(tmp);

    // 1. CORS preflight + zero cross-origin cache poisoning
    const pre = await worker.fetch(new Request("https://catalog.example/v1/query", {
      method: "OPTIONS",
      headers: { Origin: "https://beta.vera-web-cxg.pages.dev" },
    }), env);
    assert.equal(pre.status, 204);
    assert.equal(pre.headers.get("Access-Control-Allow-Origin"), "https://beta.vera-web-cxg.pages.dev");

    const rProd = await getJson("/v1/meta", env, { origin: "https://vera-web-cxg.pages.dev" });
    const rBeta = await getJson("/v1/meta", env, { origin: "https://beta.vera-web-cxg.pages.dev" });
    assert.equal(rProd.status, 200);
    assert.equal(rProd.headers.get("Access-Control-Allow-Origin"), "https://vera-web-cxg.pages.dev");
    assert.equal(rBeta.headers.get("Access-Control-Allow-Origin"), "https://beta.vera-web-cxg.pages.dev");
    assert.equal(rProd.body.titleCount, 10);
    assert.ok(rProd.body.taxonomy.subgenres.iyashikei >= 0);

    // 2. Health endpoint
    const health = await getJson("/v1/health", env);
    assert.equal(health.body.ok, true);
    assert.equal(health.body.vectorize, false);
    assert.equal(health.body.r2, true);

    // 3. media=all genre translation: Action (28) matches Spider-Man movies AND Signal Peak TV (10759);
    //    TV composite genre 10765 (Sci-Fi & Fantasy) matches Sci-Fi-only movie Metropolis (OR, not AND!),
    //    and unknown explicit genre 999999 returns empty instead of dropping the filter!
    const actionAll = await getJson("/v1/query?media=all&genres=28", env);
    const actionIds = actionAll.body.items.map((x) => x.catalogId);
    assert.ok(actionIds.includes("movie:1006"));
    assert.ok(actionIds.includes("tv:2002"), "TV Action & Adventure (10759) must match media=all&genres=28");

    const scifiFan = await getJson("/v1/query?media=all&genres=10765", env);
    const scifiFanIds = scifiFan.body.items.map((x) => x.catalogId);
    assert.ok(scifiFanIds.includes("movie:19"), "TV 10765 must match Sci-Fi-only movie Metropolis");
    assert.ok(scifiFanIds.includes("tv:3004"));

    const unknownGenre = await getJson("/v1/query?genres=999999", env);
    assert.deepEqual(unknownGenre.body.items, [], "Unknown genre ID must fail closed to []");

    // 4. Cross-DB subgenre & keyword exclusion (including allSubgenres unknown-key fail-closed in any position!)
    const cozyAnime = await getJson("/v1/query?subgenres=iyashikei", env);
    assert.deepEqual(cozyAnime.body.items.map((x) => x.catalogId), ["tv:3003"]);

    const badAllSub = await getJson("/v1/query?allSubgenres=iyashikei,not-a-real-subgenre", env);
    assert.deepEqual(badAllSub.body.items, [], "allSubgenres with ANY unknown key must fail closed to []");

    const noTimeTravel = await getJson("/v1/query?media=movie&keywords=9715&excludeKeywords=4379", env);
    assert.deepEqual(noTimeTravel.body.items.map((x) => x.catalogId), ["movie:1006"]);

    // 5. Languages=other (non en/ja/ko) & decade=1900 (<1930)
    const otherLang = await getJson("/v1/query?languages=other", env);
    const otherIds = otherLang.body.items.map((x) => x.catalogId).sort();
    assert.deepEqual(otherIds, ["movie:1001", "movie:19"]);

    const classic1900 = await getJson("/v1/query?decades=1900", env);
    assert.deepEqual(classic1900.body.items.map((x) => x.catalogId), ["movie:19"]);

    // 6. Hidden Gems sort: Quiet Lantern included, The Godfather excluded!
    const gems = await getJson("/v1/query?sort=gem", env);
    const gemIds = gems.body.items.map((x) => x.catalogId);
    assert.ok(gemIds.includes("movie:1001"));
    assert.ok(!gemIds.includes("movie:238"), "The Godfather must never appear in Hidden Gems");

    // 7. digitalOnly=1 parity with TitleMetadataSpec: classic Metropolis & Godfather stay online,
    //    recent theatrical-only Cinema Only Now (2026-11-20 within 90d of 2026-12-11) is excluded!
    const digital = await getJson("/v1/query?media=movie&digitalOnly=1", env);
    const digitalIds = digital.body.items.map((x) => x.catalogId);
    assert.ok(digitalIds.includes("movie:19"), "Pre-2015 classic without digital_date must stay online");
    assert.ok(digitalIds.includes("movie:238"));
    assert.ok(!digitalIds.includes("movie:1008"), "Recent confirmed theatrical movie within 90d must be excluded");

    // 8. Kids safety & numeric maxAge parity
    const kidsBase = await getJson("/v1/query?kidsSafe=1", env);
    const kidsIds = kidsBase.body.items.map((x) => x.catalogId);
    assert.ok(kidsIds.includes("movie:1005")); // G
    assert.ok(kidsIds.includes("tv:3003"));    // TV-PG (8)
    assert.ok(!kidsIds.includes("tv:3004"), "Unrated dark anime MUST be excluded from kidsSafe");
    assert.ok(!kidsIds.includes("movie:1006"), "PG-13 MUST be excluded from kidsSafe (<=12)");

    const age7 = await getJson("/v1/query?maxAge=7", env);
    assert.deepEqual(age7.body.items.map((x) => x.catalogId), ["movie:1005"]); // Only G (0 <= 7); PG (8) excluded!

    const age13 = await getJson("/v1/query?maxAge=13", env);
    const age13Ids = age13.body.items.map((x) => x.catalogId);
    assert.ok(age13Ids.includes("movie:1006"), "PG-13 must be allowed for maxAge=13");
    assert.ok(!age13Ids.includes("tv:3004"), "Spoiler-blocked unrated anime stays blocked at maxAge=13");

    // 9. TMDB namespace isolation: person=2 vs company=2 vs network=2 never collide!
    const p2 = await getJson("/v1/query?person=2", env);
    assert.deepEqual(p2.body.items.map((x) => x.catalogId), ["movie:1001"]);
    const c2 = await getJson("/v1/query?company=2", env);
    assert.deepEqual(c2.body.items.map((x) => x.catalogId), ["movie:1006"]);
    const n2 = await getJson("/v1/query?network=2", env);
    assert.deepEqual(n2.body.items.map((x) => x.catalogId), ["tv:2002"]);

    // 10. Series episode intelligence & total runtime filter
    const epSorted = await getJson("/v1/query?sort=ep_avg&maxTotalRuntime=400", env);
    assert.deepEqual(epSorted.body.items.map((x) => x.catalogId), ["tv:2002"]);
    assert.equal(epSorted.body.items[0].series.totalRuntime, 300);

    // 11. FTS5 search with hyphenated / operator input (zero syntax errors)
    const fts = await getJson("/v1/query?q=spider-man+OR+NOT", env);
    assert.equal(fts.status, 200);
    assert.ok(fts.body.items.some((x) => x.catalogId === "movie:1006"));

    // 12. Pagination determinism (zero duplicates across pages)
    const pg1 = await getJson("/v1/query?sort=score&limit=3&page=1", env);
    const pg2 = await getJson("/v1/query?sort=score&limit=3&page=2", env);
    assert.equal(pg1.body.items.length, 3);
    assert.equal(pg1.body.more, true);
    const ids1 = new Set(pg1.body.items.map((x) => x.catalogId));
    for (const item of pg2.body.items) assert.ok(!ids1.has(item.catalogId), "Duplicate item across pages");

    // 13. Detail + R2 episode curve, namesakes index-seek lookup, batch /v1/titles, /v1/neighbors, /v1/franchise, /v1/person
    const detail = await getJson("/v1/title/tt9000002?episodes=1", env);
    assert.equal(detail.status, 200);
    assert.equal(detail.body.title.catalogId, "tv:2002");
    assert.equal(detail.body.title.episodeCurve.seasons.length, 2);
    assert.deepEqual(detail.body.title.namesakes, [], "unique title returns empty namesakes array");

    // Insert a case-different same-media namesake + different-media + adult + low-pop namesake to verify filtering & idx_titles_title plan
    const targetTitle = String(detail.body.title.title || "").replace(/'/g, "''");
    env.DB.execSql(
      "INSERT INTO titles (pk, id, media, tmdb_id, imdb_id, title, year, runtime, net, status, pop, is_adult, meta_hash, score_hash, updated_at) VALUES "
      + `(199901, 'tv:99950', 'tv', 99950, 'tt9990050', '${targetTitle.toUpperCase()}', 2024, 58, 'StreamCo', 'returning', 920, 0, 'm1', 's1', 1),`
      + `(199902, 'movie:99951', 'movie', 99951, 'tt9990051', '${targetTitle}', 2020, 110, 'Studio', 'released', 800, 0, 'm2', 's2', 1),`
      + `(199903, 'tv:99951', 'tv', 99951, 'tt9990052', '${targetTitle}', 2022, 45, 'AdultNet', 'ended', 950, 1, 'm3', 's3', 1),`
      + `(199904, 'tv:99952', 'tv', 99952, 'tt9990053', '${targetTitle}', 1978, 30, 'Obscure', 'ended', 40, 0, 'm4', 's4', 1);`
    );
    clearWorkerCaches();
    const detailWithNs = await getJson("/v1/title/tt9000002", env);
    assert.equal(detailWithNs.status, 200);
    assert.equal(detailWithNs.body.title.namesakes.length, 1, "only non-adult mainstream (pop>=250) same-media exact-title namesake returned");
    assert.equal(detailWithNs.body.title.namesakes[0].id, "tt9990050");
    assert.equal(detailWithNs.body.title.namesakes[0].year, 2024);
    assert.equal(detailWithNs.body.title.namesakes[0].net, "StreamCo");
    const nsPlan = await env.DB.prepare(
      "EXPLAIN QUERY PLAN SELECT id, imdb_id, title, year, runtime, net, status, pop, pk "
      + "FROM titles WHERE title = ? COLLATE NOCASE AND media = ? AND pk != ? AND is_adult = 0 LIMIT 50"
    ).bind(detail.body.title.title, "tv", 4005).all();
    assert.ok(
      (nsPlan.results || []).some((r) => /SEARCH\s+titles\s+USING\s+INDEX\s+idx_titles_title/i.test(String(r.detail || ""))),
      `namesakes query must SEARCH via idx_titles_title (never SCAN), got: ${JSON.stringify(nsPlan.results)}`,
    );
    env.DB.execSql("DELETE FROM titles WHERE pk IN (199901, 199902, 199903, 199904);");
    clearWorkerCaches();

    const batch = await getJson("/v1/titles?ids=tt0068646,tv:3003", env);
    assert.equal(batch.status, 200);
    assert.equal(batch.body.items["tt0068646"].title, "The Godfather");
    assert.equal(batch.body.items["tv:3003"].title, "Tea & Clouds");

    const nb = await getJson("/v1/neighbors/movie:1006", env);
    assert.ok(nb.body.neighbors.some((x) => x.catalogId === "movie:1007"), "real precomputed neighbor graph links franchise sequel");
    assert.equal(nb.body.neighbors.find((x) => x.catalogId === "movie:1007").releaseDate, "2021-12-17");
    // Change the date in D1 only (R2 shard untouched): the neighbor must show the new D1 value.
    env.DB.execSql("UPDATE titles SET release_date = '2024-06-15' WHERE id = 'movie:1007';");
    clearWorkerCaches();
    const nbLive = await getJson("/v1/neighbors/movie:1006", env);
    assert.equal(nbLive.body.neighbors.find((x) => x.catalogId === "movie:1007").releaseDate, "2024-06-15", "neighbor is hydrated live from D1");
    env.DB.execSql("UPDATE titles SET release_date = '2021-12-17' WHERE id = 'movie:1007';");
    clearWorkerCaches();

    // Layer 2: /v1/neighbors fail-closed kidsSafe & maxAge filtering LIVE from D1 (never stale R2 flags!)
    const nbKids = await getJson("/v1/neighbors/movie:1006?kidsSafe=true", env);
    assert.ok(!nbKids.body.neighbors.some((x) => x.catalogId === "movie:1007"), "PG-13 sequel must be filtered by kidsSafe=true");
    const nbAge10 = await getJson("/v1/neighbors/movie:1006?maxAge=10", env);
    assert.ok(!nbAge10.body.neighbors.some((x) => x.catalogId === "movie:1007"), "PG-13 sequel must be filtered by maxAge=10");
    const nbAge13Before = await getJson("/v1/neighbors/movie:1006?maxAge=13", env);
    assert.ok(nbAge13Before.body.neighbors.some((x) => x.catalogId === "movie:1007"), "PG-13 sequel allowed at maxAge=13 before D1 block");
    // Simulate a daily D1 update marking movie:1007 kids_blocked=1 WITHOUT touching R2!
    env.DB.execSql("UPDATE titles SET kids_blocked = 1, kids_safe = 0 WHERE id = 'movie:1007';");
    clearWorkerCaches();
    const nbAge13After = await getJson("/v1/neighbors/movie:1006?maxAge=13", env);
    assert.ok(!nbAge13After.body.neighbors.some((x) => x.catalogId === "movie:1007"), "daily D1 kids_blocked must take effect immediately on /v1/neighbors");
    env.DB.execSql("UPDATE titles SET kids_blocked = 0 WHERE id = 'movie:1007';");
    clearWorkerCaches();

    // Restricted answers bypass every cache: a D1 block shows on the very next request, no cache clear.
    const warm = await getJson("/v1/neighbors/movie:1006?maxAge=13", env);
    assert.ok(warm.body.neighbors.some((x) => x.catalogId === "movie:1007"));
    assert.equal(warm.headers.get("Cache-Control"), "no-store", "audience-restricted answers are never cacheable");
    const frWarm = await getJson("/v1/franchise/tmdb_col:900?maxAge=13", env);
    assert.ok(frWarm.body.items.some((x) => x.catalogId === "movie:1007"));
    env.DB.execSql("UPDATE titles SET kids_blocked = 1 WHERE id = 'movie:1007';");
    const nbNoClear = await getJson("/v1/neighbors/movie:1006?maxAge=13", env);
    assert.ok(!nbNoClear.body.neighbors.some((x) => x.catalogId === "movie:1007"), "cached /v1/neighbors must not leak a newly blocked title");
    const frNoClear = await getJson("/v1/franchise/tmdb_col:900?maxAge=13", env);
    assert.ok(!frNoClear.body.items.some((x) => x.catalogId === "movie:1007"), "cached /v1/franchise must not leak a newly blocked title");
    env.DB.execSql("UPDATE titles SET kids_blocked = 0 WHERE id = 'movie:1007';");

    // Invalid maxAge fails closed (400), never unrestricted.
    for (const bad of ["-1", "abc", "13.5", "22", ""]) {
      const r = await getJson(`/v1/neighbors/movie:1006?maxAge=${bad}`, env);
      assert.equal(r.status, 400, `maxAge=${JSON.stringify(bad)} must be refused`);
    }
    // A negative stored rating is not a rating: it falls back to unrated-kids-safe evidence (JS/Lean parity).
    env.DB.execSql("UPDATE titles SET age_rating = -5, unrated_kids_safe = 0 WHERE id = 'movie:1007';");
    const negAge = await getJson("/v1/neighbors/movie:1006?maxAge=13", env);
    assert.ok(!negAge.body.neighbors.some((x) => x.catalogId === "movie:1007"), "negative age_rating must not pass maxAge");
    // A fractional stored rating is not a rating either: 7.5 must not pass maxAge=10 on the SQL path.
    env.DB.execSql("UPDATE titles SET age_rating = 7.5, unrated_kids_safe = 0 WHERE id = 'movie:1007';");
    const fracAge = await getJson("/v1/neighbors/movie:1006?maxAge=10", env);
    assert.ok(!fracAge.body.neighbors.some((x) => x.catalogId === "movie:1007"), "fractional age_rating must not pass maxAge");
    const fracQuery = await getJson("/v1/query?maxAge=10", env);
    assert.ok(!fracQuery.body.items.some((x) => x.catalogId === "movie:1007"), "fractional age_rating must not pass /v1/query maxAge");
    env.DB.execSql("UPDATE titles SET age_rating = 13 WHERE id = 'movie:1007';");

    // An R2 read failure is a 500 (no-store), never a cacheable empty 200.
    clearWorkerCaches();
    const r2Down = { ...env, BLOBS: { async get() { throw new Error("r2 down"); } } };
    const nbR2 = await getJson("/v1/neighbors/movie:1006", r2Down);
    assert.equal(nbR2.status, 500);
    assert.equal(nbR2.headers.get("Cache-Control"), "no-store");
    const nbR2After = await getJson("/v1/neighbors/movie:1006", env);
    assert.ok(nbR2After.body.neighbors.length > 0, "the failed read was not cached");
    clearWorkerCaches();

    const fr = await getJson("/v1/franchise/tmdb_col:900", env);
    assert.equal(fr.body.name, "Spider-Man Dawn Collection");
    assert.deepEqual(fr.body.items.map((x) => x.catalogId), ["movie:1006", "movie:1007"]);
    const frKids = await getJson("/v1/franchise/tmdb_col:900?maxAge=10", env);
    assert.deepEqual(frKids.body.items, [], "PG-13 franchise entries must be filtered on /v1/franchise?maxAge=10");

    // Layer 2: Wikidata awards & sourceMaterial filters (with fail-closed unknown values)
    const oscars = await getJson("/v1/query?awards=oscar_winner", env);
    assert.deepEqual(oscars.body.items.map((x) => x.catalogId), ["movie:238"]);
    assert.ok(oscars.body.items[0].awards.includes("oscar_winner"));
    assert.equal(oscars.body.items[0].sourceMaterial, "book");
    const bogusAward = await getJson("/v1/query?awards=not_a_real_award", env);
    assert.deepEqual(bogusAward.body.items, [], "unknown award must fail closed");

    const books = await getJson("/v1/query?sourceMaterial=book", env);
    assert.deepEqual(books.body.items.map((x) => x.catalogId), ["movie:238"]);
    const bogusSrc = await getJson("/v1/query?sourceMaterial=not_a_source", env);
    assert.deepEqual(bogusSrc.body.items, [], "unknown sourceMaterial must fail closed");

    const per = await getJson("/v1/person/p:2", env);
    assert.equal(per.body.name, "Claire Director");
    assert.deepEqual(per.body.items.map((x) => x.catalogId), ["movie:1001"]);

    // /v1/person must honor kidsSafe=true (not just kidsSafe=1!)
    const coppolaKids = await getJson("/v1/person/p:1776?kidsSafe=true", env);
    assert.deepEqual(coppolaKids.body.items, [], "R-rated Godfather must be filtered on /v1/person?kidsSafe=true");

    // 14. /v1/vibe graceful FTS fallback when env.VEC unbound, and Vectorize path when bound (including kidsSafe=true)
    const vibeFallback = await getJson("/v1/vibe?q=cozy+village", env);
    assert.equal(vibeFallback.body.mode, "fts_fallback");
    assert.ok(vibeFallback.body.items.some((x) => x.catalogId === "movie:1001"));

    clearWorkerCaches();
    const vecEnv = {
      ...env,
      MOOD_LIMIT: { async limit() { return { success: true }; } },
      VECTOR_DAILY_CAP: "100",
      AI: { async run() { return { data: [[0.1, 0.2, 0.3]] }; } },
      VEC: {
        async query() {
          // Deliberately return an adult anime + a safe title to prove Worker re-enforces kidsSafe!
          return { matches: [{ id: "tv:3004", score: 0.95 }, { id: "movie:1005", score: 0.88 }] };
        },
      },
    };
    const vibeVec = await getJson("/v1/vibe?q=cute+animals&kidsSafe=true", vecEnv);
    assert.equal(vibeVec.body.mode, "vectorize");
    assert.deepEqual(vibeVec.body.items.map((x) => x.catalogId), ["movie:1005"]);
    // Vectorize path parity with MAX_AGE_SQL: a fractional rating counts as unrated.
    env.DB.execSql("CREATE TEMP TABLE saved_1005 AS SELECT age_rating, unrated_kids_safe FROM titles WHERE id = 'movie:1005';");
    env.DB.execSql("UPDATE titles SET age_rating = 7.5, unrated_kids_safe = 0 WHERE id = 'movie:1005';");
    clearWorkerCaches();
    const vibeFrac = await getJson("/v1/vibe?q=cute+animals&maxAge=10", vecEnv);
    assert.equal(vibeFrac.body.mode, "vectorize");
    assert.ok(!vibeFrac.body.items.some((x) => x.catalogId === "movie:1005"), "Vectorize maxAge must treat 7.5 as unrated");
    const sqlFrac = await getJson("/v1/query?maxAge=10", env);
    assert.ok(!sqlFrac.body.items.some((x) => x.catalogId === "movie:1005"), "SQL maxAge must treat 7.5 as unrated");
    env.DB.execSql("UPDATE titles SET age_rating = (SELECT age_rating FROM saved_1005), unrated_kids_safe = (SELECT unrated_kids_safe FROM saved_1005) WHERE id = 'movie:1005'; DROP TABLE saved_1005;");

    // 15. Worker error safety: malformed % returns 400; D1 rejection is caught & returns 500 JSON + CORS without leaking detail
    const badPct = await getJson("/v1/title/%E0%A4%A", env);
    assert.equal(badPct.status, 400);

    clearWorkerCaches();
    const brokenEnv = {
      DB: { prepare() { return { bind() { return { async all() { throw new Error("secret internal d1 msg"); } }; } }; } },
    };
    const errRes = await getJson("/v1/query?sort=score", brokenEnv, { origin: "https://beta.vera-web-cxg.pages.dev" });
    assert.equal(errRes.status, 500);
    assert.equal(errRes.headers.get("Access-Control-Allow-Origin"), "https://beta.vera-web-cxg.pages.dev");
    assert.equal(errRes.body.detail, undefined, "500 response must not leak internal error message");
  } finally {
    if (env && env.DB) env.DB.close();
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("Hidden Gems lists first titles older than a year; Highest Rated breaks near-ties with awards (CatalogScoringSpec 4, 4b)", async () => {
  const tmp = mkdtempSync(join(tmpdir(), "vera-cat-worker-gem-"));
  clearWorkerCaches();
  try {
    const env = await createSeededWorkerEnv(tmp);
    const ids = async (path) => { clearWorkerCaches(); return (await getJson(path, env)).body.items.map((x) => x.catalogId); };
    const set = (sql) => env.DB.execSql(sql);

    // Two collection siblings both scored as gems: only the first released is listed.
    set("UPDATE titles SET gem_score = 800 WHERE id IN ('movie:1006', 'movie:1007');");
    let gems = await ids("/v1/query?sort=gem&media=movie");
    assert.ok(gems.includes("movie:1006"), "first film of the collection is listed");
    assert.ok(!gems.includes("movie:1007"), "a later collection sibling is a follow-up");
    // A prequel relation marks a follow-up too, whatever the dates say.
    const pk = (id) => env.DB.db.prepare("SELECT pk FROM titles WHERE id = ?").get(id).pk;
    set(`INSERT OR IGNORE INTO title_relations (from_pk, to_pk, rel, ord) VALUES (${pk("movie:1001")}, ${pk("movie:19")}, 'prequel', 0);`);
    gems = await ids("/v1/query?sort=gem&media=movie");
    assert.ok(!gems.includes("movie:1001"), "a title with a prequel is a follow-up");
    set(`DELETE FROM title_relations WHERE from_pk = ${pk("movie:1001")} AND rel = 'prequel';`);
    assert.ok((await ids("/v1/query?sort=gem&media=movie")).includes("movie:1001"));
    // ...even when the prequel's own row isn't in D1 yet (a deferred new title).
    set(`INSERT INTO title_relations (from_pk, to_pk, rel, ord) VALUES (${pk("movie:1001")}, 987654321, 'prequel', 0);`);
    assert.ok(!(await ids("/v1/query?sort=gem&media=movie")).includes("movie:1001"), "prequel row not in D1");
    set(`DELETE FROM title_relations WHERE from_pk = ${pk("movie:1001")} AND to_pk = 987654321;`);
    // AniList links run from the original: another title naming this one its sequel, side story or spin-off
    // makes it a follow-up; this title naming a spin-off of its own does not.
    for (const rel of ["sequel", "side_story", "spin_off"]) {
      set(`INSERT INTO title_relations (from_pk, to_pk, rel, ord) VALUES (${pk("movie:19")}, ${pk("movie:1001")}, '${rel}', 0);`);
      assert.ok(!(await ids("/v1/query?sort=gem&media=movie")).includes("movie:1001"), `another title's ${rel}`);
      set(`DELETE FROM title_relations WHERE from_pk = ${pk("movie:19")} AND to_pk = ${pk("movie:1001")};`);
    }
    set(`INSERT INTO title_relations (from_pk, to_pk, rel, ord) VALUES (${pk("movie:1001")}, ${pk("movie:19")}, 'spin_off', 0);`);
    assert.ok((await ids("/v1/query?sort=gem&media=movie")).includes("movie:1001"), "a title with a spin-off is the original");
    set(`DELETE FROM title_relations WHERE from_pk = ${pk("movie:1001")} AND rel = 'spin_off';`);
    // A daily build adds no collection relations: a shared collection_id with an earlier film is enough.
    const savedRels = env.DB.db.prepare("SELECT from_pk, to_pk, rel, ord FROM title_relations WHERE rel = 'collection'").all();
    set("DELETE FROM title_relations WHERE rel = 'collection';");
    assert.equal(env.DB.db.prepare("SELECT COUNT(DISTINCT collection_id) AS n FROM titles WHERE id IN ('movie:1006', 'movie:1007') AND collection_id IS NOT NULL").get().n, 1);
    gems = await ids("/v1/query?sort=gem&media=movie");
    assert.ok(gems.includes("movie:1006") && !gems.includes("movie:1007"), "later film of the same collection, no relation rows");
    for (const r of savedRels) set(`INSERT INTO title_relations (from_pk, to_pk, rel, ord) VALUES (${r.from_pk}, ${r.to_pk}, '${r.rel}', ${r.ord});`);

    // Released less than a year ago (or no date): not yet a gem.
    const d = new Date(Date.now() - 100 * 86400000).toISOString().slice(0, 10);
    set(`UPDATE titles SET release_date = '${d}' WHERE id = 'movie:1001';`);
    assert.ok(!(await ids("/v1/query?sort=gem&media=movie")).includes("movie:1001"), "under a year old");
    set("UPDATE titles SET release_date = NULL WHERE id = 'movie:1001';");
    assert.ok(!(await ids("/v1/query?sort=gem&media=movie")).includes("movie:1001"), "no release date");
    set("UPDATE titles SET release_date = '2021-05-10' WHERE id = 'movie:1001';");

    // `gems=1` keeps exactly the Hidden Gems set under any other sort (REV 174).
    const gemSet = new Set(await ids("/v1/query?sort=gem&media=movie&limit=60"));
    assert.ok(gemSet.size > 0);
    for (const s of ["popular", "newest", "az", "score"]) {
      const got = await ids(`/v1/query?gems=1&sort=${s}&media=movie&limit=60`);
      assert.deepEqual(new Set(got), gemSet, `gems=1&sort=${s}`);
    }
    // The answer says the gem filter was applied, so the app can tell an older Worker (REV 174 review 2).
    assert.equal((await getJson("/v1/query?gems=1&sort=newest&media=movie", env)).body.gems, true);
    assert.equal((await getJson("/v1/query?sort=gem&media=movie", env)).body.gems, true);
    assert.equal((await getJson("/v1/query?sort=newest&media=movie", env)).body.gems, false);
    const all = await ids("/v1/query?sort=az&media=movie&limit=60");
    assert.ok(all.some((x) => !gemSet.has(x)), "without gems=1 the other sorts list more than gems");

    // The app's Talk/News/Soap default is series-only: under All the films stay (REV 174 review).
    const { buildCatalogQuery: bq } = await import("../worker.js");
    const tvOnly = bq(new URLSearchParams("sort=score&media=all&excludeTvGenres=10767,10763,10766"));
    assert.match(tvOnly.sql, /t\.media != 'tv' OR \(t\.genre_mask & \?\) = 0/);
    assert.doesNotMatch(tvOnly.sql, /t\.media != 'movie'/);
    assert.match(bq(new URLSearchParams("sort=score&media=tv&excludeTvGenres=10767")).sql, /\(t\.genre_mask & \?\) = 0/);
    assert.doesNotMatch(bq(new URLSearchParams("sort=score&media=movie&excludeTvGenres=10767")).sql, /genre_mask & \?\) = 0/);
    const tvFilms = await ids("/v1/query?sort=az&media=all&limit=60&excludeTvGenres=10767,10763,10766");
    const plainFilms = (await ids("/v1/query?sort=az&media=all&limit=60")).filter((x) => x.startsWith("movie:"));
    assert.deepEqual(tvFilms.filter((x) => x.startsWith("movie:")), plainFilms, "films untouched under All");
    // Every decade the phone offers (11) is bound, not only the first 8.
    const dec = bq(new URLSearchParams("sort=score&decades=1900,1930,1940,1950,1960,1970,1980,1990,2000,2010,2020"));
    for (const d of [1930, 1940, 1950, 1960, 1970, 1980, 1990, 2000, 2010, 2020]) assert.ok(dec.args.includes(d), `decade ${d}`);
    assert.match(dec.sql, /t\.year < 1930/);

    // Highest Rated: two titles 5 apart; awards (3 per ceremony, max 9) lift the lower one only past a near-tie.
    set("UPDATE titles SET score = 905, score_conf = 900, awards_mask = 0 WHERE id = 'movie:1006';");
    set("UPDATE titles SET score = 900, score_conf = 900, awards_mask = 0 WHERE id = 'movie:1007';");
    const order = async () => (await ids("/v1/query?sort=score&media=movie&limit=60")).filter((x) => x === "movie:1006" || x === "movie:1007");
    assert.deepEqual(await order(), ["movie:1006", "movie:1007"]);
    set("UPDATE titles SET awards_mask = 1 | 16 WHERE id = 'movie:1007';"); // Oscar + Cannes: +6
    assert.deepEqual(await order(), ["movie:1007", "movie:1006"], "near-tie goes to the awarded film");
    set("UPDATE titles SET awards_mask = 2047 WHERE id = 'movie:1007';"); // every ceremony: still only +9
    set("UPDATE titles SET score = 910 WHERE id = 'movie:1006';");
    assert.deepEqual(await order(), ["movie:1006", "movie:1007"], "rated 10 higher always stays above");

    // The Worker's key must match schema.sql's expression index token for token, or D1 scans every title.
    const { buildCatalogQuery } = await import("../worker.js");
    for (const qs of ["sort=score", "sort=score&media=movie", "sort=score&dir=asc", "sort=score&media=movie&dir=asc"]) {
      const b = buildCatalogQuery(new URLSearchParams(qs));
      const plan = env.DB.db.prepare(`EXPLAIN QUERY PLAN ${b.sql}`).all(...b.args).map((r) => r.detail).join(" | ");
      assert.match(plan, /idx_titles_(media_)?rated/, `${qs} uses the rated index: ${plan}`);
      assert.doesNotMatch(plan, /TEMP B-TREE/, `${qs} needs no sort step: ${plan}`);
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("/v1/franchise/:titleId resolves via R2 franchise-by-title (including 0-vote stubs) and enforces fail-closed D1-authoritative audience filtering", async () => {
  const tmp = mkdtempSync(join(tmpdir(), "vera-cat-worker-fr-"));
  clearWorkerCaches();
  let env;
  try {
    env = await createSeededWorkerEnv(tmp);
    const { shardOf } = await import("../../catalog-shared/taxonomy.mjs");
    // Seed a franchise containing:
    // - movie:1005 (in D1, kids-safe G/family)
    // - movie:238 (in D1, Godfather R-rated, kids_blocked=1)
    // - tt9998881 (0-vote upcoming kids-safe stub, NOT in D1)
    // - tt9998882 (0-vote upcoming unverified stub, kidsBlocked=1, NOT in D1)
    const cid = "tvdb:777";
    const roster = {
      name: "Test Multi-Media Franchise",
      source: "tvdb",
      items: [
        // Even if R2 mistakenly marked Godfather kidsSafe=1, D1-present row is authoritative and blocks it!
        { id: "tt0068646", catalogId: "movie:238", pk: 476, media: "movie", tmdbId: 238, imdbId: "tt0068646", title: "The Godfather", year: 1972, releaseDate: "1972-03-14", posterPath: "/gf.jpg", kidsSafe: 1, kidsBlocked: 0, unratedKidsSafe: 1, ageRating: 0, stub: false },
        { id: "tt9000005", catalogId: "movie:1005", pk: 2010, media: "movie", tmdbId: 1005, imdbId: "tt9000005", title: "Family Film", year: 2021, releaseDate: "2021-01-01", posterPath: "/ff.jpg", kidsSafe: 1, kidsBlocked: 0, unratedKidsSafe: 0, ageRating: 0, stub: false },
        // M5: Non-stub title waiting in D1 pending_titles queue (absent from D1, carries explicit audience flags)
        { id: "tt9998880", catalogId: "movie:9998880", pk: 19997760, media: "movie", tmdbId: 9998880, imdbId: "tt9998880", title: "Queued Pending Film", year: 2025, releaseDate: "2025-06-01", posterPath: "/q.jpg", kidsSafe: 1, kidsBlocked: 0, unratedKidsSafe: 0, ageRating: 7, stub: false },
        { id: "tt9998881", catalogId: "tv:9998881", pk: 19997763, media: "tv", tmdbId: 9998881, imdbId: "tt9998881", title: "Upcoming Safe Spin-off", year: 2027, releaseDate: "2027-05-01", posterPath: "/up1.jpg", kidsSafe: 1, kidsBlocked: 0, unratedKidsSafe: 1, ageRating: 7, stub: true },
        // Duplicate stub entry in R2 roster — Worker must deduplicate via seenKeys.has
        { id: "tt9998881", catalogId: "tv:9998881", pk: 19997763, media: "tv", tmdbId: 9998881, imdbId: "tt9998881", title: "Upcoming Safe Spin-off", year: 2027, releaseDate: "2027-05-01", posterPath: "/up1.jpg", kidsSafe: 1, kidsBlocked: 0, unratedKidsSafe: 1, ageRating: 7, stub: true },
        { id: "tt9998882", catalogId: null, pk: 0, media: "tv", tmdbId: null, imdbId: "tt9998882", title: "Upcoming Unverified Spin-off", year: 2028, releaseDate: "2028-01-01", posterPath: null, posterUrl: "https://artworks.thetvdb.com/up2.jpg", kidsSafe: 0, kidsBlocked: 1, unratedKidsSafe: 0, ageRating: null, stub: true },
      ],
    };
    const r2Extra = new Map();
    const putShard = (prefix, key, val) => {
      const r2Key = `${prefix}/${shardOf(key)}.json`;
      const cur = r2Extra.get(r2Key) || {};
      cur[key] = val;
      r2Extra.set(r2Key, cur);
    };
    putShard("franchises", cid, roster);
    for (const k of ["tt0068646", "tt9000005", "tt9998880", "tt9998881", "tt9998882"]) putShard("franchise-by-title", k, cid);

    const origBlobs = env.BLOBS;
    const frEnv = {
      ...env,
      BLOBS: {
        async get(key) {
          if (r2Extra.has(key)) return { async json() { return r2Extra.get(key); }, async text() { return JSON.stringify(r2Extra.get(key)); } };
          return origBlobs ? origBlobs.get(key) : null;
        },
      },
    };

    // 1. Lookup by 0-vote upcoming stub OR queued pending_titles IMDb ID returns the exact same 5-item canonical roster
    const byStub = await getJson("/v1/franchise/tt9998881", frEnv);
    assert.equal(byStub.status, 200);
    assert.equal(byStub.body.collectionId, cid);
    assert.equal(byStub.body.name, "Test Multi-Media Franchise");
    assert.deepEqual(byStub.body.items.map((x) => x.imdbId), ["tt0068646", "tt9000005", "tt9998880", "tt9998881", "tt9998882"]);
    assert.equal(byStub.body.items.find((x) => x.imdbId === "tt9998880").stub, false);
    assert.equal(byStub.body.items.find((x) => x.imdbId === "tt9998881").stub, true);

    const byD1 = await getJson("/v1/franchise/tt9000005", frEnv);
    assert.equal(byD1.status, 200);
    assert.deepEqual(byD1.body.items.map((x) => x.imdbId), byStub.body.items.map((x) => x.imdbId), "100% symmetric across D1, pending, and stub members");

    // 2. Kids profile: D1-blocked Godfather is NEVER resurrected from R2 even if R2 says kidsSafe=1; queued pending + verified stub pass
    const kidsRes = await getJson("/v1/franchise/tt9998881?kidsSafe=1", frEnv);
    assert.equal(kidsRes.status, 200);
    assert.deepEqual(kidsRes.body.items.map((x) => x.imdbId), ["tt9000005", "tt9998880", "tt9998881"]);

    // 3. maxAge=6 blocks both age-7 queued film and age-7 upcoming stub while keeping G-rated movie:1005
    const age6 = await getJson("/v1/franchise/tt9998881?maxAge=6", frEnv);
    assert.equal(age6.status, 200);
    assert.deepEqual(age6.body.items.map((x) => x.imdbId), ["tt9000005"]);

    // 4. Round 3 Low 1: >75-item roster still batches D1 lookup so a D1-blocked title past index 75
    //    is NEVER resurrected from R2 under ?kidsSafe=1!
    const bigCid = "tvdb:888";
    const bigItems = [];
    for (let i = 0; i < 80; i++) {
      bigItems.push({
        id: `tt8800${String(i).padStart(3, "0")}`,
        catalogId: `movie:${880000 + i}`,
        pk: (880000 + i) * 2,
        media: "movie",
        tmdbId: 880000 + i,
        imdbId: `tt8800${String(i).padStart(3, "0")}`,
        title: `Filler ${i}`,
        year: 2000,
        releaseDate: "2000-01-01",
        posterPath: "/p.jpg",
        kidsSafe: 1,
        kidsBlocked: 0,
        unratedKidsSafe: 0,
        ageRating: 0,
        stub: true,
      });
    }
    // Put D1-blocked Godfather (pk 476) at index 80 (past the 75-item first batch) marked kidsSafe=1 in R2
    bigItems.push({
      id: "tt0068646",
      catalogId: "movie:238",
      pk: 476,
      media: "movie",
      tmdbId: 238,
      imdbId: "tt0068646",
      title: "The Godfather",
      year: 1972,
      releaseDate: "1972-03-14",
      posterPath: "/gf.jpg",
      kidsSafe: 1,
      kidsBlocked: 0,
      unratedKidsSafe: 1,
      ageRating: 0,
      stub: false,
    });
    putShard("franchises", bigCid, { name: "Big 81-Item Franchise", source: "tvdb", items: bigItems });
    const bigKids = await getJson(`/v1/franchise/${bigCid}?kidsSafe=1`, frEnv);
    assert.equal(bigKids.status, 200);
    assert.ok(!bigKids.body.items.some((x) => x.imdbId === "tt0068646"), "D1-blocked title past index 75 must never leak to kidsSafe=1");

    // 7. Daily-ingested sequel carrying raw `tmdb_col:9001` (no R2 `franchises/tmdb_col:9001` because
    //    weekly build aligned it to `tvdb:9001`) follows the `franchise-by-title` alias redirect to `tvdb:9001`,
    //    preserves `tmdbCol` for direct-sequel pinning, and orders full date before year-only date.
    clearWorkerCaches();
    env.DB.execSql("UPDATE titles SET collection_id = 'tmdb_col:9001' WHERE id = 'movie:1006';");
    putShard("franchise-by-title", "tmdb_col:9001", "tvdb:9001");
    putShard("franchises", "tvdb:9001", {
      name: "Spider-Man Official Franchise",
      source: "tvdb",
      aliases: ["tmdb_col:9001"],
      items: [
        { id: "tt9000006", catalogId: "movie:1006", pk: 2012, media: "movie", tmdbId: 1006, imdbId: "tt9000006", title: "Spider-Man Dawn", year: 2021, releaseDate: "2021-07-01", posterPath: "/sp1.jpg", tmdbCol: "tmdb_col:9001", kidsSafe: 0, kidsBlocked: 0, unratedKidsSafe: 0, ageRating: 13, stub: false },
        { id: "tt9000007", catalogId: "movie:1007", pk: 2014, media: "movie", tmdbId: 1007, imdbId: "tt9000007", title: "Spider-Man Dusk", year: 2023, releaseDate: "2023-07-01", posterPath: "/sp2.jpg", tmdbCol: "tmdb_col:9001", kidsSafe: 0, kidsBlocked: 0, unratedKidsSafe: 0, ageRating: 13, stub: false },
        { id: "tt9000099", catalogId: null, pk: 0, media: "movie", tmdbId: null, imdbId: "tt9000099", title: "Spider-Man Year-Only", year: 2023, releaseDate: "2023", posterPath: null, posterUrl: "https://artworks.thetvdb.com/sp3.jpg", kidsSafe: 0, kidsBlocked: 1, unratedKidsSafe: 0, ageRating: null, stub: true },
      ],
    });
    // Query via `tmdb_col:9001` directly AND via older franchise ID `tvdb:9001` when a brand-new daily sequel
    // (`movie:1005` updated to raw `collection_id = 'tmdb_col:9001'`, absent from weekly R2 shard) exists in D1:
    // both directions must resolve symmetrically and include the daily sequel.
    env.DB.execSql("UPDATE titles SET collection_id = 'tmdb_col:9001', release_date = '2026-06-01' WHERE id = 'movie:1005';");
    const redirectedByCid = await getJson("/v1/franchise/tmdb_col:9001", frEnv);
    assert.equal(redirectedByCid.status, 200);
    assert.equal(redirectedByCid.body.collectionId, "tvdb:9001");
    assert.equal(redirectedByCid.body.name, "Spider-Man Official Franchise");
    assert.deepEqual(
      redirectedByCid.body.items.map((x) => x.imdbId),
      ["tt9000006", "tt9000007", "tt9000099", "tt9000005"],
      "full date 2023-07-01 sorts before year-only 2023, and daily sequel tt9000005 is included",
    );
    assert.equal(redirectedByCid.body.items[0].tmdbCol, "tmdb_col:9001", "tmdbCol preserved for client direct-sequel pinning");
    const olderPage = await getJson("/v1/franchise/tvdb:9001", frEnv);
    assert.equal(olderPage.status, 200);
    assert.deepEqual(
      olderPage.body.items.map((x) => x.imdbId),
      redirectedByCid.body.items.map((x) => x.imdbId),
      "older franchise members must see daily-ingested raw tmdb_col sequels symmetrically",
    );

    // 8. Unaligned crossover item carrying `tmdbCol` (e.g., Freddy vs. Jason inside Elm Street TVDB list,
    //    NOT in `aliases`) must NEVER pull unrelated films from that TMDB collection into the TVDB franchise!
    clearWorkerCaches();
    env.DB.execSql("UPDATE titles SET collection_id = 'tmdb_col:unaligned_crossover' WHERE id = 'movie:238';");
    putShard("franchises", "tvdb:elm_test", {
      name: "Elm Street Franchise",
      source: "tvdb",
      items: [
        { id: "tt9000006", catalogId: "movie:1006", pk: 2012, media: "movie", tmdbId: 1006, imdbId: "tt9000006", title: "Elm 1", year: 2021, releaseDate: "2021-07-01", posterPath: "/e1.jpg", kidsSafe: 0, kidsBlocked: 0, unratedKidsSafe: 0, ageRating: 13, stub: false },
        { id: "tt9000007", catalogId: "movie:1007", pk: 2014, media: "movie", tmdbId: 1007, imdbId: "tt9000007", title: "Freddy vs Jason", year: 2023, releaseDate: "2023-07-01", posterPath: "/fvj.jpg", tmdbCol: "tmdb_col:unaligned_crossover", kidsSafe: 0, kidsBlocked: 0, unratedKidsSafe: 0, ageRating: 13, stub: false },
      ],
    });
    const elmRes = await getJson("/v1/franchise/tvdb:elm_test", frEnv);
    assert.equal(elmRes.status, 200);
    assert.deepEqual(
      elmRes.body.items.map((x) => x.imdbId),
      ["tt9000006", "tt9000007"],
      "unaligned crossover tmdbCol must NEVER leak movie:238 (tt0068646) from another franchise",
    );

    // 9. Unified Wikidata (`wd:Q...`) and AniList (`ani:tt...`) franchises resolve absorbed `tmdb_col:*`
    //    alias redirects and daily sequels symmetrically.
    clearWorkerCaches();
    env.DB.execSql("UPDATE titles SET collection_id = 'tmdb_col:4620' WHERE id = 'movie:1005';");
    putShard("franchise-by-title", "tmdb_col:4620", "wd:Q462");
    putShard("franchise-by-title", "tt9000006", "wd:Q462");
    putShard("franchises", "wd:Q462", {
      name: "Star Wars",
      source: "wikidata",
      aliases: ["tmdb_col:4620"],
      items: [
        { id: "tt9000006", catalogId: "movie:1006", pk: 2012, media: "movie", tmdbId: 1006, imdbId: "tt9000006", title: "Star Wars", year: 2021, releaseDate: "2021-07-01", posterPath: "/sw1.jpg", tmdbCol: "tmdb_col:4620", kidsSafe: 0, kidsBlocked: 0, unratedKidsSafe: 0, ageRating: 13, stub: false },
        { id: "tt9000007", catalogId: "movie:1007", pk: 2014, media: "movie", tmdbId: 1007, imdbId: "tt9000007", title: "The Mandalorian", year: 2023, releaseDate: "2023-07-01", posterPath: "/sw2.jpg", kidsSafe: 0, kidsBlocked: 0, unratedKidsSafe: 0, ageRating: 13, stub: false },
      ],
    });
    const wdByTitle = await getJson("/v1/franchise/tt9000006", frEnv);
    const wdByAlias = await getJson("/v1/franchise/tmdb_col:4620", frEnv);
    assert.equal(wdByTitle.status, 200);
    assert.equal(wdByAlias.status, 200);
    assert.equal(wdByTitle.body.collectionId, "wd:Q462");
    assert.equal(wdByAlias.body.collectionId, "wd:Q462");
    assert.deepEqual(
      wdByTitle.body.items.map((x) => x.imdbId),
      ["tt9000006", "tt9000007", "tt9000005"],
      "wd:Q462 returns roster + daily sequel under absorbed tmdb_col:4620",
    );
    assert.deepEqual(wdByAlias.body.items.map((x) => x.imdbId), wdByTitle.body.items.map((x) => x.imdbId));

    // 10. Franchise cache key is salted by `meta.catalog_version`, so bumping `catalog_version`
    //     invalidates cached responses instead of serving stale 6-hour `caches.default` entries.
    const prevCaches = globalThis.caches;
    const edgeStore = new Map();
    globalThis.caches = {
      default: {
        async match(req) {
          const hit = edgeStore.get(req.url);
          return hit ? hit.clone() : undefined;
        },
        async put(req, res) {
          edgeStore.set(req.url, res.clone());
        },
      },
    };
    try {
      clearWorkerCaches();
      env.DB.execSql("INSERT OR REPLACE INTO meta (key, value) VALUES ('catalog_version', 'v-old');");
      putShard("franchises", "wd:Q462", {
        name: "Star Wars Old",
        source: "wikidata",
        items: [
          { id: "tt9000006", catalogId: "movie:1006", pk: 2012, media: "movie", tmdbId: 1006, imdbId: "tt9000006", title: "Star Wars", year: 2021, releaseDate: "2021-07-01", posterPath: "/sw1.jpg", kidsSafe: 0, kidsBlocked: 0, unratedKidsSafe: 0, ageRating: 13, stub: false },
          { id: "tt9000007", catalogId: "movie:1007", pk: 2014, media: "movie", tmdbId: 1007, imdbId: "tt9000007", title: "The Mandalorian", year: 2023, releaseDate: "2023-07-01", posterPath: "/sw2.jpg", kidsSafe: 0, kidsBlocked: 0, unratedKidsSafe: 0, ageRating: 13, stub: false },
        ],
      });
      const vOld = await getJson("/v1/franchise/tt9000006", frEnv);
      assert.equal(vOld.status, 200);
      assert.equal(vOld.body.name, "Star Wars Old");
      // Simulate catalog sync updating R2 + bumping meta.catalog_version while edgeStore still holds v-old
      putShard("franchises", "wd:Q462", {
        name: "Star Wars New",
        source: "wikidata",
        items: [
          { id: "tt9000006", catalogId: "movie:1006", pk: 2012, media: "movie", tmdbId: 1006, imdbId: "tt9000006", title: "Star Wars", year: 2021, releaseDate: "2021-07-01", posterPath: "/sw1.jpg", kidsSafe: 0, kidsBlocked: 0, unratedKidsSafe: 0, ageRating: 13, stub: false },
          { id: "tt9000007", catalogId: "movie:1007", pk: 2014, media: "movie", tmdbId: 1007, imdbId: "tt9000007", title: "The Mandalorian", year: 2023, releaseDate: "2023-07-01", posterPath: "/sw2.jpg", kidsSafe: 0, kidsBlocked: 0, unratedKidsSafe: 0, ageRating: 13, stub: false },
        ],
      });
      env.DB.execSql("INSERT OR REPLACE INTO meta (key, value) VALUES ('catalog_version', 'v-new');");
      // Clear isolate RAM cache to simulate 60s TTL expiry while `edgeStore` STILL has the 6h `v-old` entry
      clearWorkerCaches();
      const vNew = await getJson("/v1/franchise/tt9000006", frEnv);
      assert.equal(vNew.status, 200);
      assert.equal(vNew.body.name, "Star Wars New", "salted cache key must bypass stale 6h edge entry after catalog_version bump");
    } finally {
      globalThis.caches = prevCaches;
    }
  } finally {
    if (env && env.DB) env.DB.close();
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("is_adult default hiding, includeAdult=1 opt-in, kidsSafe/maxAge override, and cache safety across routes", async () => {
  const tmp = mkdtempSync(join(tmpdir(), "vera-cat-worker-adult-"));
  clearWorkerCaches();
  let env;
  try {
    env = await createSeededWorkerEnv(tmp);

    // Insert two adult titles into D1:
    // - movie:99001 (pk 198002): typical adult title (is_adult=1, kids_blocked=1, age_rating=18)
    // - movie:99002 (pk 198004): adversarial mislabeled adult title (is_adult=1, kids_blocked=0, kids_safe=1, age_rating=0)
    //   to prove MAX_AGE_SQL, KIDS_SAFE_SQL, handleVibe, and handleFranchise enforce is_adult=0 defense-in-depth.
    env.DB.execSql(
      "INSERT INTO titles (pk, id, media, tmdb_id, imdb_id, title, orig_title, year, decade, release_date, runtime, lang, "
      + "age_rating, unrated_kids_safe, kids_safe, kids_blocked, is_anime, is_adult, genre_mask, genre_ids, score, score_conf, pop, overview, tags_text, meta_hash, score_hash, updated_at) VALUES "
      + "(198002, 'movie:99001', 'movie', 99001, 'tt9999001', 'Midnight Velvet', 'Midnight Velvet', 2022, 2020, '2022-05-01', 95, 'en', "
      + "18, 0, 0, 1, 0, 1, 1, '[18]', 780, 700, 300, 'Velvet cozy village adult drama.', 'velvet cozy village', 'ma1', 'sa1', 1), "
      + "(198004, 'movie:99002', 'movie', 99002, 'tt9999002', 'Mislabeled Adult Cozy', 'Mislabeled Adult Cozy', 2023, 2020, '2023-05-01', 90, 'en', "
      + "0, 1, 1, 0, 0, 1, 1, '[18]', 770, 700, 290, 'Cozy village mislabeled adult.', 'cozy village', 'ma2', 'sa2', 1);"
    );
    env.DB.execSql(
      "INSERT INTO title_people (title_pk, person_id, name, role, ord) VALUES "
      + "(198002, 'p:2', 'Claire Director', 'director', 0), "
      + "(198004, 'p:2', 'Claire Director', 'director', 0);"
    );

    // 1. /v1/query: default hides is_adult=1, includeAdult=1 shows them with Cache-Control: no-store,
    //    and kidsSafe=1 / maxAge=18 ALWAYS override includeAdult=1.
    const qDefault = await getJson("/v1/query?sort=score&limit=60", env);
    assert.equal(qDefault.status, 200);
    const qDefaultIds = qDefault.body.items.map((x) => x.catalogId);
    assert.ok(!qDefaultIds.includes("movie:99001"), "/v1/query hides is_adult=1 by default");
    assert.ok(!qDefaultIds.includes("movie:99002"), "/v1/query hides mislabeled is_adult=1 by default");
    assert.ok(qDefault.body.items.every((x) => x.isAdult === false));

    const qAdult = await getJson("/v1/query?sort=score&limit=60&includeAdult=1", env);
    assert.equal(qAdult.status, 200);
    assert.equal(qAdult.headers.get("Cache-Control"), "no-store", "includeAdult=1 must never be cached");
    assert.ok(qAdult.body.items.some((x) => x.catalogId === "movie:99001" && x.isAdult === true));
    assert.ok(qAdult.body.items.some((x) => x.catalogId === "movie:99002" && x.isAdult === true));

    // Shared cache safety: flipping is_adult in D1 is seen immediately on includeAdult=1 without clearing caches,
    // and default /v1/query still never receives adult rows.
    const qDefaultAgain = await getJson("/v1/query?sort=score&limit=60", env);
    assert.ok(!qDefaultAgain.body.items.some((x) => x.catalogId === "movie:99001"));

    const qAdultKids = await getJson("/v1/query?sort=score&limit=60&includeAdult=1&kidsSafe=1", env);
    assert.equal(qAdultKids.status, 200);
    assert.equal(qAdultKids.headers.get("Cache-Control"), "no-store");
    assert.ok(!qAdultKids.body.items.some((x) => x.catalogId === "movie:99001"), "kidsSafe=1 overrides includeAdult=1");
    assert.ok(!qAdultKids.body.items.some((x) => x.catalogId === "movie:99002"), "kidsSafe=1 enforces is_adult=0 defense-in-depth");

    const qAdultMaxAge = await getJson("/v1/query?sort=score&limit=60&includeAdult=1&maxAge=18", env);
    assert.equal(qAdultMaxAge.status, 200);
    assert.equal(qAdultMaxAge.headers.get("Cache-Control"), "no-store");
    assert.ok(!qAdultMaxAge.body.items.some((x) => x.catalogId === "movie:99001"), "maxAge=18 overrides includeAdult=1");
    assert.ok(!qAdultMaxAge.body.items.some((x) => x.catalogId === "movie:99002"), "maxAge=18 enforces is_adult=0 defense-in-depth");

    // Direct ID lookups (/v1/title and /v1/titles) remain readable and expose isAdult: true.
    const directTitle = await getJson("/v1/title/tt9999001", env);
    assert.equal(directTitle.status, 200);
    assert.equal(directTitle.body.title.catalogId, "movie:99001");
    // A clean title's page never links to an adult one.
    const gf = titlePk("movie", 238);
    env.DB.execSql(`INSERT INTO title_relations (from_pk, to_pk, rel, ord) VALUES (${gf}, 198002, 'spin_off', 90), (${gf}, ${titlePk("movie", 1001)}, 'spin_off', 91);`);
    clearWorkerCaches();
    const linked = (await getJson("/v1/title/tt0068646", env)).body.title.relations.map((r) => r.catalogId);
    assert.ok(linked.includes("movie:1001"));
    assert.ok(!linked.includes("movie:99001"), "adult relation stays out");
    assert.equal(directTitle.body.title.isAdult, true);
    const directBatch = await getJson("/v1/titles?ids=tt9999001", env);
    assert.equal(directBatch.status, 200);
    assert.equal(directBatch.body.items["tt9999001"].isAdult, true);

    // 2. /v1/person: hides adult by default, includes with includeAdult=1 (no-store), overrides under kidsSafe/maxAge.
    const pDefault = await getJson("/v1/person/p:2", env);
    assert.deepEqual(pDefault.body.items.map((x) => x.catalogId), ["movie:1001"]);
    const pAdult = await getJson("/v1/person/p:2?includeAdult=1", env);
    assert.equal(pAdult.headers.get("Cache-Control"), "no-store");
    assert.ok(pAdult.body.items.some((x) => x.catalogId === "movie:99001"));
    assert.ok(pAdult.body.items.some((x) => x.catalogId === "movie:99002"));
    const pAdultKids = await getJson("/v1/person/p:2?includeAdult=1&kidsSafe=1", env);
    assert.ok(!pAdultKids.body.items.some((x) => x.catalogId === "movie:99001" || x.catalogId === "movie:99002"));
    const pAdultAge = await getJson("/v1/person/p:2?includeAdult=1&maxAge=18", env);
    assert.ok(!pAdultAge.body.items.some((x) => x.catalogId === "movie:99001" || x.catalogId === "movie:99002"));

    // 3. /v1/neighbors and /v1/franchise with custom R2 shards pointing to adult D1 rows & R2 adult stub.
    const { NEIGHBOR_SHARD_BITS } = await import("../../catalog-shared/taxonomy.mjs");
    const r2Extra = new Map();
    const putShard = (prefix, key, val, bits) => {
      const r2Key = `${prefix}/${shardOf(key, bits)}.json`;
      const cur = r2Extra.get(r2Key) || {};
      cur[key] = val;
      r2Extra.set(r2Key, cur);
    };
    putShard("neighbors", "movie:1005", [
      { id: "movie:1001", pk: 2002, sim: 900, why: ["Drama"] },
      { id: "movie:99001", pk: 198002, sim: 850, why: ["Drama"] },
      { id: "movie:99002", pk: 198004, sim: 840, why: ["Drama"] },
    ], NEIGHBOR_SHARD_BITS);

    const adultCid = "tvdb:adult_test";
    putShard("franchises", adultCid, {
      name: "Mixed Adult Franchise",
      source: "tvdb",
      items: [
        { id: "tt9000005", catalogId: "movie:1005", pk: 2010, media: "movie", tmdbId: 1005, imdbId: "tt9000005", title: "Sunny Bear", year: 2019, releaseDate: "2019-06-15", kidsSafe: 1, kidsBlocked: 0, unratedKidsSafe: 0, ageRating: 0, isAdult: 0, stub: false },
        // R2 falsely says isAdult: 0, kidsSafe: 1 — D1 is_adult=1 must win!
        { id: "tt9999002", catalogId: "movie:99002", pk: 198004, media: "movie", tmdbId: 99002, imdbId: "tt9999002", title: "Mislabeled Adult Cozy", year: 2023, releaseDate: "2023-05-01", kidsSafe: 1, kidsBlocked: 0, unratedKidsSafe: 1, ageRating: 0, isAdult: 0, stub: false },
        // R2-only adult stub (absent from D1, carries isAdult: 1)
        { id: "tt9999003", catalogId: null, pk: 0, media: "movie", tmdbId: null, imdbId: "tt9999003", title: "Adult R2 Stub", year: 2027, releaseDate: "2027-01-01", kidsSafe: 1, kidsBlocked: 0, unratedKidsSafe: 1, ageRating: 0, isAdult: 1, stub: true },
        // Legacy deferred non-stub R2 item (absent from D1, missing isAdult, kidsBlocked: 1) must fail closed on default!
        { id: "tt9999004", catalogId: "movie:99004", pk: 198008, media: "movie", tmdbId: 99004, imdbId: "tt9999004", title: "Legacy Deferred Blocked", year: 2024, releaseDate: "2024-01-01", kidsSafe: 0, kidsBlocked: 1, unratedKidsSafe: 0, ageRating: 18, stub: false },
      ],
    });

    const origBlobs = env.BLOBS;
    const customEnv = {
      ...env,
      BLOBS: {
        async get(key) {
          if (r2Extra.has(key)) return { async json() { return r2Extra.get(key); }, async text() { return JSON.stringify(r2Extra.get(key)); } };
          return origBlobs ? origBlobs.get(key) : null;
        },
      },
    };

    const nbDefault = await getJson("/v1/neighbors/movie:1005", customEnv);
    assert.deepEqual(nbDefault.body.neighbors.map((x) => x.catalogId), ["movie:1001"]);
    const nbAdult = await getJson("/v1/neighbors/movie:1005?includeAdult=1", customEnv);
    assert.equal(nbAdult.headers.get("Cache-Control"), "no-store");
    assert.deepEqual(nbAdult.body.neighbors.map((x) => x.catalogId), ["movie:1001", "movie:99001", "movie:99002"]);
    const nbAdultKids = await getJson("/v1/neighbors/movie:1005?includeAdult=1&kidsSafe=1", customEnv);
    assert.ok(!nbAdultKids.body.neighbors.some((x) => x.catalogId === "movie:99001" || x.catalogId === "movie:99002"));
    const nbAdultAge = await getJson("/v1/neighbors/movie:1005?includeAdult=1&maxAge=18", customEnv);
    assert.ok(!nbAdultAge.body.neighbors.some((x) => x.catalogId === "movie:99001" || x.catalogId === "movie:99002"));

    const frDefault = await getJson(`/v1/franchise/${adultCid}`, customEnv);
    assert.deepEqual(frDefault.body.items.map((x) => x.imdbId), ["tt9000005"]);
    const frAdult = await getJson(`/v1/franchise/${adultCid}?includeAdult=1`, customEnv);
    assert.equal(frAdult.headers.get("Cache-Control"), "no-store");
    assert.deepEqual(frAdult.body.items.map((x) => x.imdbId), ["tt9000005", "tt9999002", "tt9999004", "tt9999003"]);
    const frAdultKids = await getJson(`/v1/franchise/${adultCid}?includeAdult=1&kidsSafe=1`, customEnv);
    assert.deepEqual(frAdultKids.body.items.map((x) => x.imdbId), ["tt9000005"]);
    const frAdultAge = await getJson(`/v1/franchise/${adultCid}?includeAdult=1&maxAge=18`, customEnv);
    assert.deepEqual(frAdultAge.body.items.map((x) => x.imdbId), ["tt9000005"]);

    // 4. /v1/vibe: both Vectorize branch and FTS fallback hide adult by default, include with includeAdult=1,
    //    and override under kidsSafe=1 / maxAge=18.
    const vibeFtsDefault = await getJson("/v1/vibe?q=cozy+village", env);
    assert.equal(vibeFtsDefault.body.mode, "fts_fallback");
    assert.ok(!vibeFtsDefault.body.items.some((x) => x.catalogId === "movie:99001" || x.catalogId === "movie:99002"));
    const vibeFtsAdult = await getJson("/v1/vibe?q=cozy+village&includeAdult=1", env);
    assert.equal(vibeFtsAdult.body.mode, "fts_fallback");
    assert.equal(vibeFtsAdult.headers.get("Cache-Control"), "no-store");
    assert.ok(vibeFtsAdult.body.items.some((x) => x.catalogId === "movie:99001"));
    assert.ok(vibeFtsAdult.body.items.some((x) => x.catalogId === "movie:99002"));
    const vibeFtsAdultKids = await getJson("/v1/vibe?q=cozy+village&includeAdult=1&kidsSafe=1", env);
    assert.ok(!vibeFtsAdultKids.body.items.some((x) => x.catalogId === "movie:99001" || x.catalogId === "movie:99002"));
    const vibeFtsAdultAge = await getJson("/v1/vibe?q=cozy+village&includeAdult=1&maxAge=18", env);
    assert.ok(!vibeFtsAdultAge.body.items.some((x) => x.catalogId === "movie:99001" || x.catalogId === "movie:99002"));

    clearWorkerCaches();
    const vecEnv = {
      ...env,
      MOOD_LIMIT: { async limit() { return { success: true }; } },
      VECTOR_DAILY_CAP: "100",
      AI: { async run() { return { data: [[0.1, 0.2, 0.3]] }; } },
      VEC: {
        async query() {
          return {
            matches: [
              { id: "movie:99001", score: 0.96 },
              { id: "movie:99002", score: 0.95 },
              { id: "movie:1005", score: 0.88 },
            ],
          };
        },
      },
    };
    const vDefault = await getJson("/v1/vibe?q=velvet", vecEnv);
    assert.equal(vDefault.body.mode, "vectorize");
    assert.deepEqual(vDefault.body.items.map((x) => x.catalogId), ["movie:1005"]);
    const vAdult = await getJson("/v1/vibe?q=velvet&includeAdult=1", vecEnv);
    assert.equal(vAdult.body.mode, "vectorize");
    assert.equal(vAdult.headers.get("Cache-Control"), "no-store");
    assert.deepEqual(vAdult.body.items.map((x) => x.catalogId), ["movie:99001", "movie:99002", "movie:1005"]);
    const vAdultKids = await getJson("/v1/vibe?q=velvet&includeAdult=1&kidsSafe=1", vecEnv);
    assert.deepEqual(vAdultKids.body.items.map((x) => x.catalogId), ["movie:1005"]);
    const vAdultAge = await getJson("/v1/vibe?q=velvet&includeAdult=1&maxAge=18", vecEnv);
    assert.deepEqual(vAdultAge.body.items.map((x) => x.catalogId), ["movie:1005"]);
  } finally {
    if (env && env.DB) env.DB.close();
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("Catalog Worker security hardening: headers, HTTPS 426, IPv6 /64 rate limit, canonicalUrl allowlist, guarded /v1/vibe", async () => {
  const { canonicalUrl, isolateLru, normalizeRateLimitIp } = await import("../http-cache.js");
  const tmp = mkdtempSync(join(tmpdir(), "vera-cat-worker-sec-"));
  clearWorkerCaches();
  let env;
  try {
    env = await createSeededWorkerEnv(tmp);

    // 1. Security headers on JSON responses
    const metaRes = await getJson("/v1/meta", env);
    assert.equal(metaRes.status, 200);
    assert.equal(metaRes.headers.get("Content-Security-Policy"), "default-src 'none'; frame-ancestors 'none'");
    assert.equal(metaRes.headers.get("X-Frame-Options"), "DENY");
    assert.equal(metaRes.headers.get("Referrer-Policy"), "no-referrer");

    // 2. Plain HTTP rejected with 426 for non-localhost, permitted for localhost
    const plainHttp = await worker.fetch(new Request("http://catalog.example/v1/health", { method: "GET" }), env);
    assert.equal(plainHttp.status, 426);
    const localHttp = await worker.fetch(new Request("http://localhost:8787/v1/health", { method: "GET" }), env);
    assert.equal(localHttp.status, 200);

    // 3. IPv6 /64 normalization before IP_LIMIT
    assert.equal(normalizeRateLimitIp("2001:0db8:0001:0002:aaaa::1"), "2001:db8:1:2::/64");
    assert.equal(normalizeRateLimitIp("2001:db8:1:2:ffff:9999::5"), "2001:db8:1:2::/64");
    assert.equal(normalizeRateLimitIp("::ffff:203.0.113.10"), "203.0.113.10");
    const seenKeys = [];
    const limEnv = { ...env, IP_LIMIT: { async limit({ key }) { seenKeys.push(key); return { success: true }; } } };
    await worker.fetch(new Request("https://catalog.example/v1/health", { headers: { "CF-Connecting-IP": "2001:db8:1:2:1111::1" } }), limEnv);
    await worker.fetch(new Request("https://catalog.example/v1/health", { headers: { "CF-Connecting-IP": "2001:0db8:0001:0002:2222::9" } }), limEnv);
    assert.deepEqual(seenKeys, ["2001:db8:1:2::/64", "2001:db8:1:2::/64"]);

    // 4. canonicalUrl strips unrecognized cache-buster params while preserving route allowlist
    assert.equal(
      canonicalUrl(new URL("https://catalog.example/v1/query?media=movie&_=12345&cachebust=xyz&sort=score")),
      "https://catalog.example/v1/query?media=movie&sort=score",
    );
    assert.equal(
      canonicalUrl(new URL("https://catalog.example/v1/meta?foo=1&bar=2")),
      "https://catalog.example/v1/meta",
    );
    assert.equal(
      canonicalUrl(new URL("https://catalog.example/v1/neighbors/tt0068646?semantic=1&limit=12&bogus=99")),
      "https://catalog.example/v1/neighbors/tt0068646?limit=12&semantic=1",
    );
    clearWorkerCaches();
    await getJson("/v1/meta?_=1", env);
    await getJson("/v1/meta?_=2", env);
    await getJson("/v1/meta?_=3", env);
    assert.equal(isolateLru.size, 1, "random cache-buster params share one LRU entry");

    // 5. /v1/vibe never calls AI/VEC when MOOD_LIMIT or VECTOR_DAILY_CAP is missing, or q exceeds 240 chars
    let aiCalls = 0;
    const unguardedVec = {
      ...env,
      AI: { async run() { aiCalls++; return { data: [[0.1, 0.2, 0.3]] }; } },
      VEC: { async query() { return { matches: [{ id: "movie:1005", score: 0.9 }] }; } },
    };
    clearWorkerCaches();
    const noLimiter = await getJson("/v1/vibe?q=cozy+village", unguardedVec);
    assert.equal(noLimiter.body.mode, "fts_fallback");
    assert.equal(aiCalls, 0);

    clearWorkerCaches();
    const noCap = await getJson("/v1/vibe?q=cozy+village", {
      ...unguardedVec,
      MOOD_LIMIT: { async limit() { return { success: true }; } },
    });
    assert.equal(noCap.body.mode, "fts_fallback");
    assert.equal(aiCalls, 0);

    clearWorkerCaches();
    const tooLong = await getJson(`/v1/vibe?q=${"a".repeat(241)}`, {
      ...unguardedVec,
      MOOD_LIMIT: { async limit() { return { success: true }; } },
      VECTOR_DAILY_CAP: "100",
    });
    assert.equal(tooLong.body.mode, "fts_fallback");
    assert.equal(aiCalls, 0);
  } finally {
    if (env && env.DB) env.DB.close();
    rmSync(tmp, { recursive: true, force: true });
  }
});
