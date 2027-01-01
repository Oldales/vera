import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, readFileSync, rmSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { buildStaticCatalogAssets, formatStaticNeighborRow, loadAnimeStudios, loadFranchiseChecked, BROWSE_PRESET_MEDIAS, BROWSE_PRESET_SORTS, BROWSE_PRESET_PAGES, RECENT_LISTS, TV_NOISE_CSV, recentListParams } from "../static-assets.mjs";
import { NEIGHBOR_SHARD_BITS, SHARD_BITS, shardOf, titlePk } from "../../catalog-shared/taxonomy.mjs";
import { EMBED_DIMS, EMBED_MODEL, TEMPLATE_VERSION } from "../../catalog-shared/vector.mjs";
import { createD1Mock } from "../../catalog-worker/d1-mock.mjs";
import { clearWorkerCaches } from "../../catalog-worker/http-cache.js";
import { handleFranchise } from "../../catalog-worker/handlers/franchise.js";
import { handleMeta, handleNeighbors, handleQuery, handleTitle } from "../../catalog-worker/handlers/routes.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const SCHEMA_PATH = resolve(HERE, "../../catalog-worker/schema.sql");

function seedFixtureDb(dbPath, r2Dir, semanticDir) {
  const db = new DatabaseSync(dbPath);
  db.exec(readFileSync(SCHEMA_PATH, "utf8"));
  const builtAt = Date.parse("2026-12-26T07:00:00Z");
  db.prepare("INSERT INTO meta (key, value) VALUES (?, ?)").run("schema_version", "1");
  db.prepare("INSERT INTO meta (key, value) VALUES (?, ?)").run("catalog_version", "daily-2026-12-26T07-00-00Z");
  db.prepare("INSERT INTO meta (key, value) VALUES (?, ?)").run("built_at", String(builtAt));
  db.prepare("INSERT INTO meta (key, value) VALUES (?, ?)").run("title_count", "6");

  const ins = db.prepare(`
    INSERT INTO titles (
      pk, id, media, tmdb_id, imdb_id, title, orig_title, year, decade, release_date, lang, runtime,
      poster_path, backdrop_path, overview, status, net, net_id,
      score, score_conf, source_count, pop, gem_score, genre_mask, subgenre_lo, subgenre_hi, awards_mask,
      is_anime, is_adult, kids_safe, kids_blocked, unrated_kids_safe, age_rating,
      imdb_r, imdb_v, tmdb_r, tmdb_v, al_r, al_v, source_material, collection_id,
      genre_ids, kw_ids, tags_text, meta_hash, score_hash, updated_at
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
  `);
  const rows = [
    // 1. Main movie (The Dark Knight)
    [titlePk("movie", 155), "movie:155", "movie", 155, "tt0468569", "The Dark Knight", "The Dark Knight", 2008, 2000, "2008-07-18", "en", 152,
      "/dk.jpg", "/dkb.jpg", "Batman faces the Joker.", "Released", "", 0,
      900, 950, 2, 900, 0, 1 | 16 | 64, 1, 0, 1,
      0, 0, 0, 0, 0, 13, 900, 2900000, 850, 32000, 0, 0, "comic", "tmdb_col:263",
      "[28,80,18]", "[849]", "superhero vigilante", "m1", "s1", builtAt],
    // 2. Sequel movie in same franchise
    [titlePk("movie", 49026), "movie:49026", "movie", 49026, "tt1345836", "The Dark Knight Rises", "The Dark Knight Rises", 2012, 2010, "2012-07-20", "en", 165,
      "/dkr.jpg", "/dkrb.jpg", "Bane arrives.", "Released", "", 0,
      840, 920, 2, 820, 0, 1 | 64, 0, 0, 0,
      0, 0, 0, 0, 0, 13, 840, 1800000, 780, 22000, 0, 0, "comic", "tmdb_col:263",
      "[28,18]", "[849]", "superhero", "m2", "s2", builtAt],
    // 3. Same-name namesake movie (pop >= 250)
    [titlePk("movie", 9991), "movie:9991", "movie", 9991, "tt9991000", "the dark knight", "The Dark Knight", 1995, 1990, "1995-05-01", "en", 95,
      "/old.jpg", null, "An earlier film.", "Released", "", 0,
      780, 700, 2, 300, 810, 64, 0, 0, 0,
      0, 0, 0, 0, 0, 13, 760, 5000, 740, 400, 0, 0, null, null,
      "[18]", "[]", "drama", "m3", "s3", builtAt],
    // 4. Adult anime movie (must NEVER appear in static neighbors, franchises, browse, namesakes, or relations)
    [titlePk("movie", 6666), "movie:6666", "movie", 6666, "tt6666000", "The Dark Knight", "Adult Film", 2010, 2010, "2010-01-01", "en", 90,
      "/ad.jpg", null, "Adult only.", "Released", "", 0,
      750, 500, 2, 600, 700, 64, 0, 0, 0,
      1, 1, 0, 1, 0, 18, 700, 2500, 700, 200, 0, 0, null, "tmdb_col:263",
      "[18]", "[]", "", "m4", "s4", builtAt],
    // 5. TV series with episodeCurve
    [titlePk("tv", 1399), "tv:1399", "tv", 1399, "tt0944947", "Game of Thrones", "Game of Thrones", 2011, 2010, "2011-04-17", "en", 57,
      "/got.jpg", "/gotb.jpg", "Winter is coming.", "Ended", "HBO", 49,
      910, 960, 2, 950, 0, 64, 0, 0, 4,
      0, 0, 0, 0, 0, 17, 920, 2300000, 840, 24000, 0, 0, "book", null,
      "[18]", "[]", "fantasy", "m5", "s5", builtAt],
    // 6. Anime series (Hidden gem + anime)
    [titlePk("tv", 31911), "tv:31911", "tv", 31911, "tt1355642", "Fullmetal Alchemist: Brotherhood", "Hagane", 2009, 2000, "2009-04-05", "ja", 24,
      "/fma.jpg", "/fmab.jpg", "Two brothers.", "Ended", "MBS", 94,
      920, 940, 3, 780, 890, 4 | 64, 0, 0, 1024,
      1, 0, 0, 0, 0, 14, 910, 200000, 870, 2000, 910, 300000, "manga", null,
      "[16,18]", "[]", "alchemy", "m6", "s6", builtAt],
  ];
  for (const r of rows) ins.run(...r);

  db.prepare("INSERT INTO title_tags (title_pk, tag, source, weight) VALUES (?,?,?,?)").run(titlePk("movie", 155), "vigilante", "tmdb", 90);
  db.prepare("INSERT INTO title_tags (title_pk, tag, source, weight) VALUES (?,?,?,?)").run(titlePk("movie", 155), "sub:noir", "derived", 100);
  db.prepare("INSERT INTO title_people (title_pk, person_id, name, role, ord) VALUES (?,?,?,?,?)").run(titlePk("movie", 155), "p:525", "Christopher Nolan", "director", 0);
  db.prepare("INSERT INTO title_relations (from_pk, to_pk, rel, ord) VALUES (?,?,?,?)").run(titlePk("movie", 155), titlePk("movie", 49026), "sequel", 0);
  db.prepare("INSERT INTO title_relations (from_pk, to_pk, rel, ord) VALUES (?,?,?,?)").run(titlePk("movie", 155), titlePk("movie", 6666), "side_story", 1);

  const writeShard = (dir, key, val, bits = SHARD_BITS) => {
    mkdirSync(dir, { recursive: true });
    const sh = shardOf(key, bits);
    const p = join(dir, `${sh}.json`);
    let obj = {};
    try { obj = JSON.parse(readFileSync(p, "utf8")); } catch { /* new */ }
    obj[key] = val;
    writeFileSync(p, JSON.stringify(obj));
  };

  // Episodes blob
  writeShard(join(r2Dir, "episodes"), "tv:1399", { seasons: [{ s: 1, avg: 9.1 }] }, SHARD_BITS);

  // Layer 2 neighbors (includes adult movie:6666 and TV show tv:1399 to test filtering)
  writeShard(join(r2Dir, "neighbors"), "movie:155", [
    { pk: titlePk("movie", 49026), sim: 910, rel: "sequel", why: ["franchise", "director"] },
    { pk: titlePk("movie", 6666), sim: 850, why: ["adult"] },
    { pk: titlePk("tv", 1399), sim: 700, why: ["tone"] },
  ], NEIGHBOR_SHARD_BITS);

  // Layer 3 semantic neighbors (10-bit shards, includes adult movie:6666)
  writeShard(semanticDir, "movie:155", [
    { pk: titlePk("movie", 9991), sim: 840 },
    { pk: titlePk("movie", 6666), sim: 820 },
    { pk: titlePk("tv", 31911), sim: 790 },
  ], SHARD_BITS);

  // Franchises + franchise-by-title (aligned alias tmdb_col:263 -> tvdb:100, plus an adult stub)
  writeShard(join(r2Dir, "franchises"), "tvdb:100", {
    name: "The Dark Knight Trilogy",
    aliases: ["tmdb_col:263"],
    items: [
      { pk: titlePk("movie", 155), tmdbCol: "tmdb_col:263" },
      { pk: titlePk("movie", 49026), tmdbCol: "tmdb_col:263" },
      { id: "tt0372784", imdbId: "tt0372784", media: "movie", title: "Batman Begins", year: 2005, releaseDate: "2005-06-15", stub: true, isAdult: 0, kidsBlocked: 0, kidsSafe: 0, unratedKidsSafe: 0, ageRating: 13 },
      { id: "tt9999999", imdbId: "tt9999999", media: "movie", title: "Adult Stub", year: 2011, releaseDate: "2011-01-01", stub: true, isAdult: 1, kidsBlocked: 1, kidsSafe: 0, unratedKidsSafe: 0, ageRating: 18 },
    ],
  }, SHARD_BITS);
  writeShard(join(r2Dir, "franchise-by-title"), "tt0468569", "tvdb:100", SHARD_BITS);
  writeShard(join(r2Dir, "franchise-by-title"), "tmdb_col:263", "tvdb:100", SHARD_BITS);
  writeShard(join(r2Dir, "franchise-by-title"), "tt8888888", "tvdb:missing", SHARD_BITS);

  // Main studios: only the non-adult anime may end up with them.
  writeFileSync(join(r2Dir, "anime-studios.json"), JSON.stringify({
    "movie:155": ["Not An Anime Studio"],
    "movie:6666": ["Adult Studio"],
    "tv:31911": ["Bones"],
  }));
  // Titles the full build settled: the adult one stays unmarked even when listed; movie:155 is left out (unresolved).
  writeFileSync(join(r2Dir, "franchise-checked.json"), JSON.stringify(["movie:6666", "tv:1399", "tv:31911"]));

  return { db, builtAt };
}

function makeR2Mock(r2Dir, semanticDir, semSlot, semGen) {
  return {
    async get(key) {
      if (key === "vectors/active.json") {
        const body = JSON.stringify({
          schema: 1,
          model: EMBED_MODEL,
          template: TEMPLATE_VERSION,
          dims: EMBED_DIMS,
          coverageMilli: 1000,
          titles: 6,
          index: { count: 6 },
          slot: semSlot,
          generation: semGen,
          neighbors: { slot: semSlot, generation: semGen, titles: 6 },
        });
        return { async json() { return JSON.parse(body); }, async text() { return body; } };
      }
      let p = join(r2Dir, key);
      if (key.startsWith(`semantic/${semSlot}/`)) {
        p = join(semanticDir, key.slice(`semantic/${semSlot}/`.length));
      }
      try {
        const txt = readFileSync(p, "utf8");
        return { async json() { return JSON.parse(txt); }, async text() { return txt; } };
      } catch {
        return null;
      }
    },
  };
}

test("buildStaticCatalogAssets matches dynamic Worker handlers 1:1 and never leaks adult titles", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vera-static-test-"));
  try {
    const dbPath = join(dir, "catalog.sqlite");
    const r2Dir = join(dir, "r2");
    const semDir = join(dir, "semantic");
    const outDir = join(dir, "static-out");
    const { db, builtAt } = seedFixtureDb(dbPath, r2Dir, semDir);
    db.close();

    const semGen = "full-2026-12-26T06-00-00Z";
    const summary = buildStaticCatalogAssets({
      dbPath,
      r2Dir,
      semanticDir: semDir,
      semanticGeneration: semGen,
      outDir,
      nowMs: builtAt,
    });

    assert.equal(summary.titleCount, 6);
    assert.equal(summary.hasSemantic, true);
    assert.equal(summary.semanticGeneration, semGen);
    // 1 _headers + 1 meta + 1 ids + 51 browse + 4096 t + 1024 ep + 4096 nb + 1024 fr + 1024 frt = 11318
    assert.equal(summary.totalFiles, 11318);
    assert.ok(summary.totalFiles < 20000, "stays under Workers Free 20k asset cap");

    // Verify compact static ids.json omits adult movie:6666 and round-trips all non-adult IDs losslessly
    const idsMap = JSON.parse(readFileSync(join(outDir, "s", "v1", "ids.json"), "utf8"));
    assert.equal(idsMap.v, 1);
    assert.deepEqual(idsMap.m, [155, 468569, 9991, 9991000, 49026, 1345836], "non-adult movies only (no 6666)");
    assert.deepEqual(idsMap.t, [1399, 944947, 31911, 1355642], "non-adult series only");

    // Verify _headers has CORS + Cache-Control + nosniff
    const hdrs = readFileSync(join(outDir, "_headers"), "utf8");
    assert.match(hdrs, /Access-Control-Allow-Origin:\s*\*/);
    assert.match(hdrs, /Cache-Control:\s*public,\s*max-age=3600,\s*s-maxage=86400/);
    assert.match(hdrs, /X-Content-Type-Options:\s*nosniff/);

    // Verify dynamic Worker parity using real handlers over the same SQLite + R2
    clearWorkerCaches();
    const d1 = createD1Mock(dbPath, { initSchema: false });
    const env = {
      DB: d1,
      BLOBS: makeR2Mock(r2Dir, semDir, "b", semGen),
      SEMANTIC_NEIGHBORS: "1",
    };

    try {
      // 1. Meta parity
      const workerMeta = (await handleMeta(env)).body;
      const staticMeta = JSON.parse(readFileSync(join(outDir, "s", "v1", "meta.json"), "utf8"));
      assert.equal(staticMeta.catalogVersion, workerMeta.catalogVersion);
      assert.equal(staticMeta.titleCount, workerMeta.titleCount);
      assert.equal(staticMeta.semanticGeneration, semGen);

      // 2. Title parity (catalogId, imdbId, TV with episodes=1, and adult title direct lookup)
      for (const [id, eps] of [["movie:155", false], ["tt0468569", false], ["tv:1399", true], ["tt6666000", false], ["tv:31911", false], ["tt1355642", false]]) {
        const w = (await handleTitle(env, id, new URLSearchParams(eps ? { episodes: "1" } : {}))).body.title;
        const sh = JSON.parse(readFileSync(join(outDir, "s", "v1", "t", `${shardOf(id, NEIGHBOR_SHARD_BITS)}.json`), "utf8"));
        const { mainStudios, franchiseChecked, ...st } = sh[id]; // static only: the Worker doesn't send them
        assert.equal(franchiseChecked, st.catalogId === "tv:31911" ? true : undefined, `franchiseChecked of ${id} (non-adult anime only)`);
        assert.deepEqual(mainStudios, st.catalogId === "tv:31911" ? ["Bones"] : undefined, `mainStudios of ${id}`);
        if (eps && st.media === "tv") {
          const epKey = st.catalogId || st.id;
          const epSh = JSON.parse(readFileSync(join(outDir, "s", "v1", "ep", `${shardOf(epKey, SHARD_BITS)}.json`), "utf8"));
          st.episodeCurve = Object.prototype.hasOwnProperty.call(epSh, epKey) ? epSh[epKey] : null;
        }
        assert.deepEqual(st, w, `Title parity mismatch for ${id} (episodes=${eps})`);
      }
      // Adult title must NOT appear in movie:155's relations or namesakes
      const dkStatic = JSON.parse(readFileSync(join(outDir, "s", "v1", "t", `${shardOf("movie:155", NEIGHBOR_SHARD_BITS)}.json`), "utf8"))["movie:155"];
      assert.ok(dkStatic.relations.every((r) => r.catalogId !== "movie:6666"));
      assert.ok(dkStatic.namesakes.every((n) => n.catalogId !== "movie:6666"));

      // 3. Neighbors + semantic parity (slim rows carry every field read by JS neighborRow & Kotlin parseNeighborRow, and NO adult movie:6666)
      const wNb = (await handleNeighbors(env, "movie:155", new URLSearchParams({ semantic: "1", limit: "24" }))).body;
      const stNbShard = JSON.parse(readFileSync(join(outDir, "s", "v1", "nb", `${shardOf("movie:155", NEIGHBOR_SHARD_BITS)}.json`), "utf8"));
      const stNb = stNbShard["movie:155"];
      const projectNb = (n) => ({
        id: n.id,
        catalogId: n.catalogId,
        media: n.media,
        tmdbId: n.tmdbId,
        imdbId: n.imdbId,
        title: n.title,
        releaseDate: n.releaseDate,
        posterPath: n.posterPath,
        genreIds: n.genreIds,
        score: n.score,
        pop: n.pop,
        lang: n.lang,
        isAdult: n.isAdult,
        scores: {
          imdb: { v: n.scores.imdb.v },
          tmdb: { r: n.scores.tmdb.r, v: n.scores.tmdb.v },
          al: { v: n.scores.al.v },
        },
        sim: n.sim,
        ...(n.rel ? { rel: n.rel } : {}),
        ...(Array.isArray(n.why) ? { why: n.why } : {}),
      });
      assert.deepEqual(stNb.neighbors, wNb.neighbors.map(projectNb));
      assert.deepEqual(stNb.semantic, wNb.semantic.map(projectNb));
      assert.equal(stNb.semanticGeneration, wNb.semanticGeneration);
      assert.ok(stNb.neighbors.every((n) => n.id !== "movie:6666" && !n.isAdult));
      assert.ok(stNb.semantic.every((n) => n.id !== "movie:6666" && !n.isAdult));

      // 4. Franchise parity (by title ID, collection ID, and tmdb_col alias; NO adult item or adult stub)
      const wFr = (await handleFranchise(env, "tt0468569", new URLSearchParams())).body;
      const frtSh = JSON.parse(readFileSync(join(outDir, "s", "v1", "frt", `${shardOf("tt0468569", SHARD_BITS)}.json`), "utf8"));
      const mappedCid = frtSh["tt0468569"];
      assert.equal(mappedCid, "tvdb:100");
      const frSh = JSON.parse(readFileSync(join(outDir, "s", "v1", "fr", `${shardOf(mappedCid, SHARD_BITS)}.json`), "utf8"));
      assert.deepEqual(frSh[mappedCid], wFr);
      assert.ok(frSh[mappedCid].items.every((i) => !i.isAdult && i.imdbId !== "tt6666000" && i.imdbId !== "tt9999999"));
      // Also check tmdb_col:263 resolves to tvdb:100 in frt, and dangling pointer tt8888888 -> tvdb:missing is omitted
      const frtAlias = JSON.parse(readFileSync(join(outDir, "s", "v1", "frt", `${shardOf("tmdb_col:263", SHARD_BITS)}.json`), "utf8"));
      assert.equal(frtAlias["tmdb_col:263"], "tvdb:100");
      const frtDangling = JSON.parse(readFileSync(join(outDir, "s", "v1", "frt", `${shardOf("tt8888888", SHARD_BITS)}.json`), "utf8"));
      assert.equal(Object.prototype.hasOwnProperty.call(frtDangling, "tt8888888"), false);
      // Slim neighbor row matches Worker `tmdb:<id>` fallback when imdb_id is null
      assert.equal(formatStaticNeighborRow({ id: "movie:999", media: "movie", tmdb_id: 999, imdb_id: null, title: "No IMDb" }).id, "tmdb:999");

      // 5. All 48 Browse presets match live Worker handleQuery 1:1 (and contain 0 adult titles)
      for (const mediaKey of BROWSE_PRESET_MEDIAS) {
        for (const sort of BROWSE_PRESET_SORTS) {
          for (const page of BROWSE_PRESET_PAGES) {
            const sp = new URLSearchParams({
              media: mediaKey === "anime" ? "tv" : mediaKey,
              sort,
              dir: "desc",
              page: String(page),
              limit: "24",
              hasImdb: "1",
              releasedBefore: "2026-12-26",
            });
            if (mediaKey === "anime") sp.set("isAnime", "1");
            if (mediaKey !== "movie") sp.set("excludeTvGenres", TV_NOISE_CSV);
            const wB = (await handleQuery(env, sp, builtAt)).body;
            const stB = JSON.parse(readFileSync(join(outDir, "s", "v1", "browse", `${mediaKey}-${sort}-p${page}.json`), "utf8"));
            assert.deepEqual(stB, wB, `Browse preset mismatch: ${mediaKey}-${sort}-p${page}`);
            assert.ok(stB.items.every((i) => !i.isAdult));
          }
        }
      }
    } finally {
      d1.close();
    }

    // Fail-closed check: building without R2 shards omits ep/nb/fr/frt, and requireR2 throws loudly
    // (with recent titles now, for the billboard's lists: a film, a series, an anime, and two that may not be in them)
    const recentDb = new DatabaseSync(dbPath);
    const copyAs = (from, id, over) => {
      const row = { ...recentDb.prepare("SELECT * FROM titles WHERE id = ?").get(from), ...over, id };
      const [media, tmdb] = id.split(":");
      Object.assign(row, { pk: titlePk(media, Number(tmdb)), media, tmdb_id: Number(tmdb), imdb_id: `tt${tmdb.padStart(7, "0")}` });
      const cols = Object.keys(row);
      recentDb.prepare(`INSERT INTO titles (${cols.join(",")}) VALUES (${cols.map(() => "?").join(",")})`).run(...Object.values(row));
    };
    copyAs("movie:155", "movie:7001", { title: "Recent Film", release_date: "2026-11-01", collection_id: null });
    copyAs("movie:155", "movie:7002", { title: "Recent Adult", release_date: "2026-11-01", is_adult: 1, collection_id: null });
    copyAs("movie:155", "movie:7003", { title: "Half A Year Old", release_date: "2026-06-01", collection_id: null });
    copyAs("tv:1399", "tv:7004", { title: "Recent Series", release_date: "2026-11-01", is_anime: 0 });
    copyAs("tv:31911", "tv:7005", { title: "Recent Anime", release_date: "2026-11-01", is_anime: 1 });
    recentDb.close();
    const dbOnlyOut = join(dir, "db-only-out");
    const dbOnly = buildStaticCatalogAssets({ dbPath, outDir: dbOnlyOut, nowMs: builtAt });
    assert.equal(dbOnly.groups.t.shards, 4096);
    const dbOnlyAnime = JSON.parse(readFileSync(join(dbOnlyOut, "s", "v1", "t", `${shardOf("tv:31911", NEIGHBOR_SHARD_BITS)}.json`), "utf8"))["tv:31911"];
    assert.equal("mainStudios" in dbOnlyAnime, false);
    assert.equal("franchiseChecked" in dbOnlyAnime, false, "no franchise-checked.json: nothing claims it was checked");
    // The billboard's recent lists answer what the live Worker does, and never hold an adult title
    clearWorkerCaches();
    const liveDb = createD1Mock(dbPath);
    try {
      const want = { films: ["movie:7001"], series: ["tv:7004"], anime: ["tv:7005"] };
      for (const list of Object.keys(RECENT_LISTS)) {
        const file = JSON.parse(readFileSync(join(dbOnlyOut, "s", "v1", "browse", `recent-${list}.json`), "utf8"));
        assert.deepEqual(file.items.map((i) => i.catalogId), want[list]);
        assert.ok(file.items.every((i) => i.overview), `${list} carries descriptions`);
        assert.deepEqual(file, (await handleQuery({ DB: liveDb }, new URLSearchParams(recentListParams(list, builtAt)), builtAt)).body);
      }
    } finally {
      liveDb.close();
    }
    assert.equal(dbOnly.groups.ep.shards, 0);
    assert.equal(dbOnly.groups.nb.shards, 0);
    assert.equal(dbOnly.groups.fr.shards, 0);
    assert.equal(dbOnly.groups.frt.shards, 0);
    assert.throws(
      () => buildStaticCatalogAssets({ dbPath, outDir: dbOnlyOut, requireR2: true, nowMs: builtAt }),
      /--require-r2/,
    );
  } finally {
    try { rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); } catch { /* transient Windows Defender scan lock on 11k test files */ }
  }
});

test("loadFranchiseChecked: none without the file, and a broken one stops the build", () => {
  const dir = mkdtempSync(join(tmpdir(), "vera-checked-test-"));
  try {
    assert.equal(loadFranchiseChecked("").size, 0);
    assert.equal(loadFranchiseChecked(dir).size, 0, "an R2 directory from an older build");
    const file = join(dir, "franchise-checked.json");
    writeFileSync(file, JSON.stringify(["tv:1", "movie:2"]));
    assert.deepEqual([...loadFranchiseChecked(dir)], ["tv:1", "movie:2"]);
    for (const broken of ["", "[\"tv:1\"", "{}", "null", "[1]"]) {
      writeFileSync(file, broken);
      assert.throws(() => loadFranchiseChecked(dir), undefined, broken);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("loadAnimeStudios: none without the file, cleaned names, six at most", () => {
  const dir = mkdtempSync(join(tmpdir(), "vera-studios-test-"));
  try {
    assert.equal(loadAnimeStudios("").size, 0);
    assert.equal(loadAnimeStudios(dir).size, 0, "an R2 directory from an older build");
    writeFileSync(join(dir, "anime-studios.json"), JSON.stringify({
      "tv:1": [" Bones ", "", null, 7, "MAPPA"],
      "tv:2": ["", null],
      "tv:3": "Bones",
      "tv:4": ["a", "b", "c", "d", "e", "f", "g"],
    }));
    assert.deepEqual([...loadAnimeStudios(dir)], [["tv:1", ["Bones", "MAPPA"]], ["tv:4", ["a", "b", "c", "d", "e", "f"]]]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
