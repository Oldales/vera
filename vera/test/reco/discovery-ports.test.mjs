// Pure-ESM unit tests for ADR-0004: host port, single-owner provider adapters (AniList, TheTVDB, TMDB image),
// createWatch factory, and the createDiscovery composition root + lifecycle verbs (zero node:vm).
import test from "node:test";
import assert from "node:assert/strict";
import { createTestHost } from "../../reco/host.js";
import { createAnilistClient } from "../../reco/providers/anilist.js";
import { createTvdbClient } from "../../reco/providers/tvdb.js";
import { TMDB_IMAGE_BASE, tmdbImageUrl } from "../../reco/providers/tmdb-img.js";
import { createWatch } from "../../reco/watch.js";
import { createDiscovery } from "../../reco/discovery.js";

test("createDiscovery(createTestHost(...)) wires isolated domain handles in pure ESM", () => {
  const hostA = createTestHost({ viewer: { id: "alice", stremioId: "s-a", kids: false } });
  const hostB = createTestHost({ viewer: { id: "bob", stremioId: "s-b", kids: true }, kidsAge: 9 });

  const a = createDiscovery(hostA);
  const b = createDiscovery(hostB);

  for (const handle of ["host", "genres", "vectors", "anilist", "tvdb", "watch", "catalog", "taste", "tags", "signals", "recs", "billboard", "moreLike", "moods"]) {
    assert.ok(a[handle], `handle ${handle} is wired`);
    assert.ok(b[handle], `second instance wires ${handle}`);
  }
  assert.notEqual(a.recs, b.recs, "instances share no state");
  assert.notEqual(a.anilist, b.anilist, "each discovery instance owns its own AniList adapter");
  assert.notEqual(a.tvdb, b.tvdb, "each discovery instance owns its own TVDB adapter");
  assert.equal(a.tags.anilist, a.anilist, "tags shares the discovery AniList adapter");
  assert.equal(a.tags.tvdb, a.tvdb, "tags shares the discovery TVDB adapter");
  assert.ok(!("_tvdbJwt" in a.tags), "tags no longer exposes private _tvdbJwt");
  assert.ok(Array.isArray(a.moods.BUILTIN_MOODS) && a.moods.BUILTIN_MOODS.length > 0, "moods wired directly in pure ESM");
});

test("createDiscovery lifecycle verbs: onAccountSwitch, onViewerSwitch, trimCaches", () => {
  const host = createTestHost({
    viewer: { id: "v1", stremioId: "p1", kids: false },
    localData: {
      "vera.forYouTmdb": JSON.stringify({
        v: 4,
        ids: { tt1: [1, [18], "en"], tt2: [2, [35], "en"] },
        imdb: { "movie/1": "tt1", "movie/2": "tt2" },
        recs: { "movie/1": { at: 10 }, "movie/2": { at: 20 } },
        disc: { a: { at: 10 }, b: { at: 20 } },
      }),
    },
  });
  let aliasesCleared = 0;
  let aliasesTrimmed = 0;
  const search = {
    TMDB_GENRE_NAMES: {},
    librarySince: { p1: 12345 },
    librarySyncAsked: "p1",
    clearEpisodeAliases() { aliasesCleared++; },
    trimEpisodeAliases() { aliasesTrimmed++; },
  };
  const d = createDiscovery({ host, search });

  // Seed in-memory caches & in-flight state across subsystems
  d.billboard.billboardCurating.set("v1:p1:home", Promise.resolve());
  const poolState = { aborted: false };
  d.moods.moodPools.set("v1:p1:cozy", poolState);
  d.moods.moodRowsInFlight.set("v1:p1:rows", Promise.resolve());
  d.tvdb._jwt = { key: "k", token: "secret-jwt", exp: Date.now() + 60_000 };
  d.watch.library = new Map([["tt1", { _id: "tt1" }]]);
  d.watch._marksCache = { key: "k", map: new Map() };

  // onViewerSwitch aborts mood pools, clears in-flight billboard/mood maps, drops watch library cache, keeps TVDB JWT
  d.onViewerSwitch();
  assert.equal(poolState.aborted, true, "onViewerSwitch aborts active mood pools");
  assert.equal(d.moods.moodPools.size, 0);
  assert.equal(d.moods.moodRowsInFlight.size, 0);
  assert.equal(d.billboard.billboardCurating.size, 0);
  assert.equal(d.watch.library, null);
  assert.equal(d.watch._marksCache, null);
  assert.ok(d.tvdb._jwt, "same-account viewer switch keeps TVDB JWT");

  // Re-seed for onAccountSwitch
  const pool2 = { aborted: false };
  d.moods.moodPools.set("v1:p1:dark", pool2);
  d.billboard.billboardCurating.set("v1:p1:home", Promise.resolve());
  d.onAccountSwitch();
  assert.equal(pool2.aborted, true, "onAccountSwitch aborts active mood pools");
  assert.equal(d.moods.moodPools.size, 0);
  assert.equal(d.billboard.billboardCurating.size, 0);
  assert.equal(d.tvdb._jwt, null, "onAccountSwitch invalidates TVDB JWT");
  assert.equal(aliasesCleared, 1, "onAccountSwitch clears episode aliases");
  assert.deepEqual(search.librarySince, {});
  assert.equal(search.librarySyncAsked, null);

  // trimCaches shrinks persisted vera.forYouTmdb and trims episode aliases
  d.trimCaches();
  assert.equal(aliasesTrimmed, 1);
  const trimmed = JSON.parse(host.local.getItem("vera.forYouTmdb"));
  assert.equal(Object.keys(trimmed.recs).length, 1, "oldest half of recs evicted");
  assert.equal(Object.keys(trimmed.disc).length, 0, "disc cache cleared on storage trim");
});

test("shared AniList adapter enforces one 429 cooldown across moreLike, tags, and moods (fixes cooldown bypass)", async () => {
  let hits = 0;
  const host = createTestHost({
    fetch: async () => {
      hits++;
      return { ok: false, status: 429, json: async () => ({}) };
    },
  });
  const d = createDiscovery(host);

  assert.equal(d.tags.anilistCanRequest(), true);
  // Trigger an AniList query from moreLike.anilistCollection (which previously bypassed the shared cooldown)
  const colRes = await d.moreLike.anilistCollection(
    "series",
    "tt0409591",
    { name: "Naruto", original_name: "ナルト", first_air_date: "2002-10-03", genres: [{ id: 16 }], origin_country: ["JP"] },
    "2026-01-01",
    () => true,
    Date.now() + 5000,
  );
  assert.equal(colRes.collection, null);
  assert.equal(colRes.complete, false);
  assert.equal(hits, 1, "moreLike performed one AniList query");

  // Shared cooldown is now tripped for tags and any subsequent query
  assert.equal(d.tags.anilistCanRequest(), false, "tags sees the cooldown tripped by moreLike");
  const blocked = await d.anilist.query("query { Page { pageInfo { total } } }", {});
  assert.equal(blocked.rateLimited, true);
  assert.equal(hits, 1, "subsequent query short-circuits without hitting the network");

  // Budget enforcement on fresh client
  let okHits = 0;
  const budgetClient = createAnilistClient({
    host: createTestHost({
      fetch: async () => {
        okHits++;
        return { ok: true, status: 200, json: async () => ({ data: { ok: true } }) };
      },
    }),
    maxPerMin: 2,
  });
  assert.equal((await budgetClient.query("q1", {})).ok, true);
  assert.equal((await budgetClient.query("q2", {})).ok, true);
  const third = await budgetClient.query("q3", {});
  assert.equal(third.rateLimited, true, "third request within 1 min hits shared budget");
  assert.equal(okHits, 2);
  // Interactive callers (respectBudget: false) are not starved by soft 20/min budget and do not consume it
  const interactive = await budgetClient.query("q-interactive", {}, { respectBudget: false });
  assert.equal(interactive.ok, true, "interactive query bypasses soft 20/min budget");
  assert.equal(okHits, 3);
  assert.equal(budgetClient.reqTimes.length, 2, "interactive query does not consume background tagging budget");
  // Active 429 cooldown still blocks interactive callers
  budgetClient.tripCooldown(60000);
  const cooled = await budgetClient.query("q-interactive-2", {}, { respectBudget: false });
  assert.equal(cooled.rateLimited, true, "active 429 cooldown still blocks interactive callers");
  assert.equal(okHits, 3);
});

test("shared TheTVDB v4 adapter coalesces concurrent JWT logins, uses native tvFetch fallback, and invalidates JWT on 401", async () => {
  let loginCalls = 0;
  let stdFetchCalls = 0;
  let tvFetchCalls = 0;
  const host = createTestHost({
    apiKeys: { tvdbKey: "tvdb-secret" },
    tvFetch: async (url, init) => {
      tvFetchCalls++;
      if (String(url).endsWith("/login")) {
        loginCalls++;
        await new Promise((r) => setTimeout(r, 15));
        return { status: 200, body: JSON.stringify({ data: { token: `jwt-${loginCalls}` } }) };
      }
      if (String(url).includes("/series/42/extended")) {
        return { status: 401, body: "{}" };
      }
      return { status: 200, body: JSON.stringify({ data: { ok: true, method: init.method } }) };
    },
    fetch: async () => {
      stdFetchCalls++;
      return { ok: true, status: 200, json: async () => ({}) };
    },
  });

  const tvdb = createTvdbClient({ host });
  const [a, b] = await Promise.all([tvdb.jwt(), tvdb.jwt()]);
  assert.equal(loginCalls, 1, "concurrent jwt() calls coalesce into one /login request");
  assert.equal(a.token, "jwt-1");
  assert.equal(b.token, "jwt-1");
  assert.equal(tvFetchCalls, 1, "native tvFetch transport used when available");
  assert.equal(stdFetchCalls, 0, "standard fetch skipped when native tvFetch responds");

  // 401 automatically invalidates cached JWT so next jwt() re-authenticates
  const unauth = await tvdb.getJson("series/42/extended", { token: a.token });
  assert.equal(unauth.ok, false);
  assert.equal(unauth.status, 401);
  assert.equal(tvdb._jwt, null, "401 invalidates cached JWT");

  const reauth = await tvdb.jwt();
  assert.equal(loginCalls, 2);
  assert.equal(reauth.token, "jwt-2");

  // Helpers
  assert.equal(tvdb.posterUrl("/banners/x.jpg"), "https://artworks.thetvdb.com/banners/x.jpg");
  assert.equal(tvdb.posterUrl("https://cdn.example/x.jpg"), "https://cdn.example/x.jpg");
  assert.equal(tvdb.posterUrl("http://insecure/x.jpg"), null);
  assert.equal(tvdb.imdbOf({ remoteIds: [{ type: 2, id: "tt1234567" }] }), "tt1234567");
});

test("tags.tvdbTags treats TVDB 404 as retryable failure instead of empty cached answer", async () => {
  const host = createTestHost({
    apiKeys: { tvdbKey: "tvdb-secret" },
    fetch: async (url) => {
      if (String(url).endsWith("/login")) {
        return { ok: true, status: 200, json: async () => ({ data: { token: "jwt-404" } }) };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    },
  });
  const d = createDiscovery(host);
  const res = await d.tags.tvdbTags("series", "tt9999999", () => undefined);
  assert.deepEqual(res, { failed: true }, "TVDB 404 must return { failed: true } so tags.js retries later");
});

test("tmdbImageUrl builds validated and unvalidated TMDB image URLs consistently", () => {
  assert.equal(TMDB_IMAGE_BASE, "https://image.tmdb.org/t/p/");
  assert.equal(tmdbImageUrl("/abc.jpg"), "https://image.tmdb.org/t/p/w342/abc.jpg");
  assert.equal(tmdbImageUrl("/abc.jpg", "w780"), "https://image.tmdb.org/t/p/w780/abc.jpg");
  assert.equal(tmdbImageUrl("/bad/path.jpg", "w342", { validate: true }), null);
  assert.equal(tmdbImageUrl("/ok_1-2.jpg", "w342", { validate: true }), "https://image.tmdb.org/t/p/w342/ok_1-2.jpg");
  assert.equal(tmdbImageUrl("", "w342", { empty: "" }), "");
  assert.equal(tmdbImageUrl(null), null);
});

test("createWatch({ host }) tracks film watched state purely through the injected host port", () => {
  const host = createTestHost({
    viewer: { id: "v1", stremioId: "p1", kids: false },
    library: new Map([
      ["tt0133093", { _id: "tt0133093", type: "movie", state: { timesWatched: 1, duration: 8160000, timeOffset: 0 } }],
      ["tt0137523", { _id: "tt0137523", type: "movie", state: { timesWatched: 0, duration: 8340000, timeOffset: 4170000 } }],
    ]),
  });
  const watch = createWatch({ host });
  const done = watch.of(host.library.raw().get("tt0133093"));
  assert.equal(done.watched, true);
  const mid = watch.of(host.library.raw().get("tt0137523"));
  assert.equal(mid.watched, false);
  assert.equal(mid.stage, "started");
  assert.ok(mid.place > 0.49 && mid.place < 0.51);
  assert.ok(mid.share > 0.49 && mid.share < 0.51);
});
