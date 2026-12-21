import test from "node:test";
import assert from "node:assert/strict";
import {
  createStreamPipeline,
  createEpisodeAliases,
  veraMovieYearAllowed,
  veraAcceptedMovieYears,
  veraMovieHasYearMismatch,
  veraOnlyThisEpisode,
} from "../../picker/index.js";
import { createCatalog } from "../../reco/catalog.js";

function makeMemoryStorage() {
  const m = new Map();
  return {
    getItem(k) { return m.has(k) ? m.get(k) : null; },
    setItem(k, v) { m.set(k, String(v)); },
    removeItem(k) { m.delete(k); },
  };
}

function makeRawStream(filename, idx = 1) {
  return {
    st: {
      name: `Addon ${idx}\n1080p`,
      title: `${filename}\n1080p BluRay`,
      url: `https://example.invalid/stream/${idx}`,
      behaviorHints: { filename },
    },
    addon: "Torrentio",
    addonKey: "addon:1",
  };
}

test("PickerSpec §7: veraMovieYearAllowed accepts regional + original release years while blocking remakes", () => {
  // Spirited Away: Cinemeta US release 2003 + Studio Ghibli / TMDB original release 2001
  assert.equal(veraMovieYearAllowed([2003, 2001], [2001]), true);
  assert.equal(veraMovieYearAllowed([2003, 2001], [2002]), true);
  assert.equal(veraMovieYearAllowed([2003, 2001], [2003]), true);
  assert.equal(veraMovieYearAllowed([2003, 2001], [1995]), false);
  assert.equal(veraMovieYearAllowed([2003, 2001], [2010]), false);

  // Remake protection: Dune (2021) vs Dune (1984)
  assert.equal(veraMovieYearAllowed([2021], [2021]), true);
  assert.equal(veraMovieYearAllowed([2021], [1984]), false);
  assert.equal(veraMovieYearAllowed([1984], [1984]), true);
  assert.equal(veraMovieYearAllowed([1984], [2021]), false);

  // Remake protection: The Lion King (1994) vs (2019)
  assert.equal(veraMovieYearAllowed([1994], [1994]), true);
  assert.equal(veraMovieYearAllowed([1994], [2019]), false);

  // Regional + original year still rejects later remake: Oldboy (2003 original, 2005 US) vs 2013 remake
  assert.equal(veraMovieYearAllowed([2005, 2003], [2003]), true);
  assert.equal(veraMovieYearAllowed([2005, 2003], [2005]), true);
  assert.equal(veraMovieYearAllowed([2005, 2003], [2013]), false);

  // Empty accepted or empty file years never reject
  assert.equal(veraMovieYearAllowed([], [2001]), true);
  assert.equal(veraMovieYearAllowed([2003], []), true);
});

test("Spirited Away (tt0245429): Cinemeta 2003 + warmed TMDB original 2001 keeps all 24 2001 filenames", async () => {
  const storage = makeMemoryStorage();
  let tmdbCalls = 0;
  const aliases = createEpisodeAliases({
    store: storage,
    hasTmdbKey: () => true,
    tmdbFind: async (id) => {
      tmdbCalls++;
      assert.equal(id, "tt0245429");
      return { movie_results: [{ id: 129, release_date: "2001-07-20" }] };
    },
  });
  const pipeline = createStreamPipeline({ aliasAdapter: aliases });

  const meta = { id: "tt0245429", type: "movie", name: "Spirited Away", releaseInfo: "2003" };
  const rawEntries = [
    ...Array.from({ length: 24 }, (_, i) => makeRawStream(`Spirited.Away.2001.1080p.BluRay.x264-GRP${i}.mkv`, i + 1)),
    ...Array.from({ length: 8 }, (_, i) => makeRawStream(`Spirited.Away.1080p.BluRay.x264-NOYR${i}.mkv`, i + 25)),
    makeRawStream("Wrong.Film.1995.1080p.BluRay.mkv", 99),
  ];

  // Before warming, Cinemeta's regional 2003 would see a mismatch against the 2001 filenames
  assert.equal(veraMovieHasYearMismatch(rawEntries, meta, null, null, null, aliases), true);

  const warmed = await pipeline.warmFilmYearIfNeeded({ rawEntries, meta, type: "movie", metaId: "tt0245429" });
  assert.equal(warmed, 2001);
  assert.equal(tmdbCalls, 1);
  assert.equal(aliases.cachedFilmYear("tt0245429"), 2001);

  const kept = pipeline.prepareStreams({
    rawEntries, meta, type: "movie", videoId: "tt0245429", metaId: "tt0245429", warm: false,
  });
  assert.equal(kept.length, 32, "all 24 2001 files + 8 undated files kept; wrong 1995 file dropped");
  assert.equal(kept.filter((x) => /2001/.test(x.st.behaviorHints.filename)).length, 24);
  assert.equal(kept.some((x) => /1995/.test(x.st.behaviorHints.filename)), false);

  // Subsequent call hits cache with zero extra TMDB calls
  await pipeline.warmFilmYearIfNeeded({ rawEntries, meta, type: "movie", metaId: "tt0245429" });
  assert.equal(tmdbCalls, 1);
});

test("Keyless fallback: warmFilmYear resolves original release year from Vera Catalog /v1/titles when TMDB key is absent", async () => {
  const storage = makeMemoryStorage();
  const catalog = createCatalog({
    endpoint: "https://catalog.example.test",
    fetch: async (url) => {
      assert.ok(url.includes("/v1/titles") && url.includes("ids=tt0245429"), `unexpected url: ${url}`);
      return {
        ok: true,
        status: 200,
        async json() {
          return { items: { tt0245429: { imdbId: "tt0245429", media: "movie", releaseDate: "2001-07-20", year: 2001 } } };
        },
      };
    },
  });
  const aliases = createEpisodeAliases({
    store: storage,
    hasTmdbKey: () => false,
    catalogFilmYear: (id) => catalog.fetchFilmYear(id),
  });
  const pipeline = createStreamPipeline({ aliasAdapter: aliases });
  const meta = { id: "tt0245429", type: "movie", name: "Spirited Away", releaseInfo: "2003" };
  const rawEntries = [makeRawStream("Spirited.Away.2001.1080p.BluRay.mkv", 1)];

  const y = await pipeline.warmFilmYearIfNeeded({ rawEntries, meta, type: "movie", metaId: "tt0245429" });
  assert.equal(y, 2001);
  const kept = pipeline.prepareStreams({ rawEntries, meta, type: "movie", videoId: "tt0245429", metaId: "tt0245429", warm: false });
  assert.equal(kept.length, 1, "single 2001 file is no longer discarded to empty");
});

test("Remake protection holds in veraOnlyThisEpisode for Dune (1984 vs 2021) and Oldboy (2003/2005 vs 2013)", () => {
  const aliases = createEpisodeAliases({ store: makeMemoryStorage(), hasTmdbKey: () => false });
  aliases.rememberFilmYear("tt1160419", 2021); // Dune (2021)
  aliases.rememberFilmYear("tt0087182", 1984); // Dune (1984)
  aliases.rememberFilmYear("tt0364569", 2003); // Oldboy (2003 original)

  // Dune (2021) keeps 2021 and rejects 1984
  const dune2021 = [
    makeRawStream("Dune.2021.2160p.BluRay.mkv", 1),
    makeRawStream("Dune.1984.2160p.BluRay.mkv", 2),
  ];
  veraOnlyThisEpisode(
    dune2021,
    { metaItem: { content: { type: "Ready", content: { id: "tt1160419", type: "movie", name: "Dune", releaseInfo: "2021" } } } },
    { videoId: "tt1160419", type: "movie" },
    { aliasAdapter: aliases },
  );
  assert.deepEqual(dune2021.map((x) => x.st.behaviorHints.filename), ["Dune.2021.2160p.BluRay.mkv"]);

  // Dune (1984) keeps 1984 and rejects 2021
  const dune1984 = [
    makeRawStream("Dune.2021.2160p.BluRay.mkv", 1),
    makeRawStream("Dune.1984.1080p.BluRay.mkv", 2),
  ];
  veraOnlyThisEpisode(
    dune1984,
    { metaItem: { content: { type: "Ready", content: { id: "tt0087182", type: "movie", name: "Dune", releaseInfo: "1984" } } } },
    { videoId: "tt0087182", type: "movie" },
    { aliasAdapter: aliases },
  );
  assert.deepEqual(dune1984.map((x) => x.st.behaviorHints.filename), ["Dune.1984.1080p.BluRay.mkv"]);

  // Oldboy (2003 original, Cinemeta regional 2005) accepts 2003 and 2005, rejects 2013 remake
  const oldboy = [
    makeRawStream("Oldboy.2003.1080p.BluRay.mkv", 1),
    makeRawStream("Oldboy.2005.1080p.BluRay.mkv", 2),
    makeRawStream("Oldboy.2013.2160p.BluRay.mkv", 3),
  ];
  veraOnlyThisEpisode(
    oldboy,
    { metaItem: { content: { type: "Ready", content: { id: "tt0364569", type: "movie", name: "Oldboy", releaseInfo: "2005" } } } },
    { videoId: "tt0364569", type: "movie" },
    { aliasAdapter: aliases },
  );
  assert.deepEqual(
    oldboy.map((x) => x.st.behaviorHints.filename),
    ["Oldboy.2003.1080p.BluRay.mkv", "Oldboy.2005.1080p.BluRay.mkv"],
  );
});

test("Zero-latency guard: warmFilmYearIfNeeded skips network when no filename year mismatches metaYear", async () => {
  let called = 0;
  const aliases = createEpisodeAliases({
    store: makeMemoryStorage(),
    hasTmdbKey: () => true,
    tmdbFind: async () => { called++; return { movie_results: [{ release_date: "2021-10-22" }] }; },
  });
  const pipeline = createStreamPipeline({ aliasAdapter: aliases });
  const meta = { id: "tt1160419", type: "movie", name: "Dune", releaseInfo: "2021" };
  const rawEntries = [makeRawStream("Dune.2021.1080p.BluRay.mkv", 1)];

  const y = await pipeline.warmFilmYearIfNeeded({ rawEntries, meta, type: "movie", metaId: "tt1160419" });
  assert.equal(y, 0);
  assert.equal(called, 0, "no lookup fired when filenames already match catalog year");
});

test("veraAcceptedMovieYears includes meta.released alongside meta.releaseInfo without losing remake guard", () => {
  const years = veraAcceptedMovieYears(
    { id: "tt0245429", type: "movie", name: "Spirited Away", releaseInfo: "2003", released: "2001-07-20T00:00:00.000Z" },
    null, null, null, null,
  );
  assert.deepEqual(years, [2003, 2001]);
});

test("rememberFilmYears batches storage writes and clearEpisodeAliases removes vera.filmYears", () => {
  let writes = 0;
  let removed = [];
  const m = new Map();
  const storage = {
    getItem(k) { return m.has(k) ? m.get(k) : null; },
    setItem(k, v) { writes++; m.set(k, String(v)); },
    removeItem(k) { removed.push(k); m.delete(k); },
  };
  const aliases = createEpisodeAliases({ store: storage, hasTmdbKey: () => false });
  const n = aliases.rememberFilmYears([
    ["tt0245429", "2001-07-20"],
    ["tt0364569", 2003],
    ["tt1160419", "2021-10-22"],
  ]);
  assert.equal(n, 3);
  assert.equal(writes, 1, "batch rememberFilmYears writes localStorage once for all films");
  assert.equal(aliases.cachedFilmYear("tt0245429"), 2001);
  assert.equal(aliases.cachedFilmYear("tt0364569"), 2003);

  aliases.clearEpisodeAliases();
  assert.ok(removed.includes("vera.filmYears"), "account switch clears persisted vera.filmYears");
  assert.equal(aliases.cachedFilmYear("tt0245429"), 0);
});
