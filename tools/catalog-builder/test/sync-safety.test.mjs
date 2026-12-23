// What a sync run must not get wrong between runs: adult flips, id mix-ups, old "not found" answers, stale R2 shards.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { IMDB_NOT_FOUND_TTL_MS, resolveCandidateTmdbId, runCatalogBuild } from "../build.mjs";
import { assertFewEmptiedShards } from "../delta.mjs";
import { planR2Uploads } from "../deploy-r2.mjs";
import { buildAnimeRollups } from "../sources/anime.mjs";
import { createTmdbClient, openTmdbCache } from "../sources/tmdb.mjs";
import { allowedForKidsAge, computeKidsMeta } from "../../catalog-shared/scoring.mjs";
import { matchesAudienceMeta } from "../../catalog-worker/query-builder.js";

const DAY = 86400000;

test("fetchChangedIds keeps a title TMDB now marks adult, so its row is read again", async () => {
  const client = createTmdbClient("k", {
    minDelayMs: 0,
    fetchFn: async () => ({
      status: 200, ok: true, headers: { get: () => null },
      json: async () => ({ total_pages: 1, results: [{ id: 11, adult: false }, { id: 12, adult: true }, { id: 13, adult: null }, { id: 0 }] }),
    }),
  });
  assert.deepEqual([...await client.fetchChangedIds("movie", 7, 1)], [11, 12, 13]);
});

test("buildAnimeRollups keeps a film and a series that share one IMDb id apart", () => {
  const node = (id, format, popularity) => ({
    id, format, popularity, meanScore: 80, isAdult: false, genres: ["Action"], tags: [], studios: { nodes: [] }, relations: { edges: [] },
  });
  const fribb = new Map([
    [1, { anilistId: 1, media: "tv", imdbId: "tt5000001", tmdbId: 501, tvdbId: null, malId: null }],
    [2, { anilistId: 2, media: "movie", imdbId: "tt5000001", tmdbId: 502, tvdbId: null, malId: null }],
  ]);
  const { byMediaImdb } = buildAnimeRollups([node(1, "TV", 9000), node(2, "MOVIE", 100)], fribb);
  assert.equal(byMediaImdb.get("tv:tt5000001").tmdbId, 501);
  assert.equal(byMediaImdb.get("movie:tt5000001").tmdbId, 502);
});

test("an IMDb id TMDB didn't know is asked again after two weeks, and a failed lookup is not an answer", async () => {
  const cache = openTmdbCache(":memory:");
  let answer = null, calls = 0;
  const tmdbClient = { findByImdb: async () => { calls++; if (answer instanceof Error) throw answer; return answer; } };
  const ask = (nowMs, more = {}) => resolveCandidateTmdbId({ cache, tmdbClient, imdbId: "tt7000001", media: "movie", nowMs, ...more });

  const t0 = Date.parse("2026-12-01T00:00:00Z");
  assert.equal((await ask(t0)).tmdbId, null);
  assert.equal(calls, 1);
  assert.equal((await ask(t0 + 13 * DAY)).tmdbId, null);
  assert.equal(calls, 1, "a recent no is kept");

  answer = new Error("TMDB 503");
  const failed = await ask(t0 + IMDB_NOT_FOUND_TTL_MS);
  assert.deepEqual([failed.tmdbId, failed.failed, calls], [null, true, 2]);

  answer = { media: "tv", tmdbId: 77 };
  assert.equal((await ask(t0 + 15 * DAY, { canHydrate: false })).tmdbId, null, "over the run's budget: left for the next run");
  assert.equal(calls, 2);
  const found = await ask(t0 + 15 * DAY);
  assert.deepEqual([found.media, found.tmdbId, calls], ["tv", 77, 3]);
  const kept = await ask(t0 + 400 * DAY);
  assert.deepEqual([kept.media, kept.tmdbId, calls], ["tv", 77, 3], "a found id has no end date");
});

test("planR2Uploads sends changed shards and \"{}\" over the ones that are gone, once", () => {
  const prevManifest = { "episodes/001.json": "a", "episodes/002.json": "b", "franchises/001.json": "c" };
  const nextManifest = { "episodes/001.json": "a", "franchises/001.json": "c2", "neighbors/001.json": "n" };
  assert.deepEqual(planR2Uploads({ nextManifest, prevManifest }), [
    { rel: "franchises/001.json", empty: false },
    { rel: "neighbors/001.json", empty: false },
    { rel: "episodes/002.json", empty: true },
  ]);
  assert.deepEqual(planR2Uploads({ nextManifest, prevManifest, prefix: "franchises/" }), [{ rel: "franchises/001.json", empty: false }]);
  assert.deepEqual(planR2Uploads({ nextManifest, prevManifest: nextManifest }), [], "the next run leaves it alone");
});

test("assertFewEmptiedShards lets a few shards go and stops when a source came back empty", () => {
  const manifest = (prefix, from, to) => Object.fromEntries(Array.from({ length: to - from }, (_, i) => [`${prefix}/${from + i}.json`, "h"]));
  const prev = { ...manifest("franchises", 0, 100), ...manifest("episodes", 0, 5) };
  assertFewEmptiedShards(prev, { ...manifest("franchises", 25, 100) }); // 25 of 100, and 5 of 5 in a tiny prefix
  assert.throws(() => assertFewEmptiedShards(prev, { ...manifest("franchises", 26, 100), ...manifest("episodes", 0, 5) }), /franchises: 26 of 100 shards/);
  assertFewEmptiedShards({}, prev);
});

test("a full build stops before a source that came back empty wipes its shards; a daily one keeps the last manifest", async () => {
  const tmp = mkdtempSync(join(tmpdir(), "vera-cat-shards-"));
  try {
    const fixtures = join(tmp, "fx");
    mkdirSync(fixtures);
    writeFileSync(join(fixtures, "tmdb.json"), JSON.stringify({
      "movie:238": {
        id: 238, title: "The Godfather", release_date: "1972-03-14", status: "Released", runtime: 175, original_language: "en",
        origin_country: ["US"], poster_path: "/gf.jpg", overview: "Mafia patriarch.", adult: false, vote_average: 8.7,
        vote_count: 20000, popularity: 180, genres: [{ id: 80, name: "Crime" }], external_ids: { imdb_id: "tt0068646" },
        keywords: { keywords: [] }, credits: { cast: [], crew: [] }, release_dates: { results: [] },
      },
    }));
    const prevManifest = join(tmp, "prev-manifest.json");
    const prev = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`episodes/f${String(i).padStart(2, "0")}.json`, "old"]));
    writeFileSync(prevManifest, JSON.stringify(prev));
    const run = (name, more) => runCatalogBuild({ mode: "full", fixtures, out: join(tmp, name), prevManifest, nowMs: Date.parse("2026-12-20T00:00:00Z"), ...more });

    await assert.rejects(() => run("stopped"), /episodes: 40 of 40 shards would be emptied/);
    assert.equal(existsSync(join(tmp, "stopped/r2-manifest.json")), false, "nothing to deploy from");

    const forced = await run("forced", { allowEmpty: true });
    assert.equal(forced.r2Updated, true);
    const next = JSON.parse(readFileSync(join(tmp, "forced/r2-manifest.json"), "utf8"));
    assert.equal(planR2Uploads({ nextManifest: next, prevManifest: prev, dir: join(tmp, "forced/r2") }).filter((u) => u.empty).length, 40);

    const partial = await run("partial", { maxHydrate: 5 });
    assert.equal(partial.r2Updated, false);
    assert.deepEqual(JSON.parse(readFileSync(join(tmp, "partial/r2-manifest.json"), "utf8")), prev);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("an empty age rating means unrated, never \"all ages\"", () => {
  assert.equal(computeKidsMeta({ ageRating: "", genreIds: [27] }).ageRating, null);
  assert.equal(computeKidsMeta({ ageRating: 0 }).ageRating, 0);
  const row = { isAdult: 0, kidsBlocked: 0, kidsSafe: 0, unratedKidsSafe: 0 };
  const kid = { kidsSafe: false, maxAge: 7, includeAdult: false };
  for (const ageRating of ["", null, undefined]) {
    assert.equal(matchesAudienceMeta({ ...row, ageRating }, kid), false, `matchesAudienceMeta ${JSON.stringify(ageRating)}`);
    assert.equal(allowedForKidsAge(7, { ...row, ageRating }), false, `allowedForKidsAge ${JSON.stringify(ageRating)}`);
  }
  assert.equal(matchesAudienceMeta({ ...row, ageRating: 7 }, kid), true);
  assert.equal(matchesAudienceMeta({ ...row, ageRating: 12 }, kid), false);
});
