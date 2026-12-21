import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { runWithApiKeys, repoRoot as _veraRepoRoot } from "../repo.mjs";

const root = (process.env.VERA_BUILD || _veraRepoRoot);
const source = root ? readFileSync(join(root, "dxbi.plugin.js"), "utf8") : "";
function setup(token = "", fail = false) {
  const a = source.indexOf("      async veraAbout(type, id) {");
  const b = source.indexOf("      // Watch party", a);
  assert.ok(a > 0 && b > a);
  const calls = [], cache = new Map();
  const api = runWithApiKeys(`({${source.slice(a, b)}})`, {
    settings: { tmdbKey: token }, AbortSignal,
    readCached: k => cache.get(k), writeCached: (k, v) => cache.set(k, v),
    fetch: async url => {
      calls.push(url);
      if (fail && url.includes("themoviedb")) return { ok: false };
      const data = url.includes("cinemeta") ? { meta: { creator: ["Creator"], status: "Ended", released: "2020-01-01", cast: ["Actor"], writer: "Writer" } }
        : url.includes("/find/") ? { tv_results: [{ id: 42 }], movie_results: [{ id: 43 }] }
        : url.includes("/tv/") ? {
          created_by: [{ name: "TV Creator" }],
          status: "Returning Series",
          credits: { cast: [{ name: "Actor", character: "Hero", profile_path: "/photo.jpg" }] },
          images: { posters: [
            { file_path: "/titled.jpg", iso_639_1: "en", width: 2000, aspect_ratio: 0.667, vote_average: 10, vote_count: 50 },
            { file_path: "/small.jpg", iso_639_1: null, width: 600, aspect_ratio: 0.667, vote_average: 10, vote_count: 50 },
            { file_path: "/wide.jpg", iso_639_1: null, width: 2000, aspect_ratio: 1.778, vote_average: 10, vote_count: 50 },
            { file_path: "/tv-clean.jpg", iso_639_1: null, width: 2000, aspect_ratio: 0.667, vote_average: 8.5, vote_count: 20 },
          ] },
          content_ratings: { results: [{ iso_3166_1: "GB", rating: "15" }, { iso_3166_1: "US", rating: "TV-MA" }] },
        }
        : {
          credits: { cast: [{ name: "Movie Actor", character: "Lead", profile_path: "/movie.jpg" }] },
          images: { posters: [{ file_path: "/small-only.jpg", iso_639_1: null, width: 800, aspect_ratio: 0.667, vote_average: 9, vote_count: 10 }] },
          release_dates: { results: [{ iso_3166_1: "US", release_dates: [{ certification: "PG", type: 4 }, { certification: "PG-13", type: 3 }] }] },
        };
      return { ok: true, json: async () => data };
    },
  });
  return { api, calls, cache };
}
test("series About works without a key, caches facts, rejects non-IMDb IDs", { skip: !root }, async () => {
  const { api, calls } = setup();
  const out = await api.veraAbout("series", "tt123");
  assert.equal(out.creators[0], "Creator"); assert.equal(out.status, "Ended");
  assert.equal(out.released, "2020-01-01");
  assert.equal(out.heroPoster, null); assert.equal(out.certification, null);
  await api.veraAbout("series", "tt123"); assert.equal(calls.length, 1);
  assert.equal(await api.veraAbout("series", "custom"), null); assert.equal(calls.length, 1);
});
test("series TMDB enrichment and movie credits use their proper endpoints", { skip: !root }, async () => {
  const { api, calls } = setup("key");
  const tv = await api.veraAbout("series", "tt123");
  assert.equal(tv.creators[0], "TV Creator"); assert.equal(tv.status, "Returning Series");
  assert.equal(tv.cast[0].character, "Hero"); assert.equal(tv.cast[0].photo, "https://image.tmdb.org/t/p/w185/photo.jpg");
  assert.equal(tv.heroPoster, "https://image.tmdb.org/t/p/w780/tv-clean.jpg");
  assert.equal(tv.certification, "TV-MA");
  assert.ok(calls.some(u => u.includes("/tv/42?append_to_response=credits,images,content_ratings")));
  const film = await api.veraAbout("movie", "tt123");
  assert.equal(film.cast[0].name, "Movie Actor"); assert.equal(film.creators.length, 0);
  assert.equal(film.heroPoster, null);
  assert.equal(film.certification, "PG-13");
  assert.ok(calls.some(u => u.includes("/movie/43?append_to_response=credits,images,release_dates")));
});
test("failed TMDB enrichment preserves Cinemeta and is retried", { skip: !root }, async () => {
  const { api, calls, cache } = setup("key", true);
  assert.equal((await api.veraAbout("series", "tt123")).creators[0], "Creator");
  assert.equal(cache.size, 0);
  await api.veraAbout("series", "tt123"); assert.equal(calls.length, 4);
});
test("certification falls back to non-US and skips blank ratings", { skip: !root }, async () => {
  const a = source.indexOf("      async veraAbout(type, id) {");
  const b = source.indexOf("      // Watch party", a);
  const api = runWithApiKeys(`({${source.slice(a, b)}})`, {
    settings: { tmdbKey: "key" }, AbortSignal,
    readCached: () => undefined, writeCached: () => {},
    fetch: async url => {
      const data = url.includes("cinemeta") ? { meta: { cast: [] } }
        : url.includes("/find/") ? { tv_results: [{ id: 1 }], movie_results: [{ id: 2 }] }
        : url.includes("/tv/") ? { credits: { cast: [] }, content_ratings: { results: [{ iso_3166_1: "US", rating: "   " }, { iso_3166_1: "GB", rating: "15" }] } }
        : { credits: { cast: [] }, release_dates: { results: [{ iso_3166_1: "FR", release_dates: [{ certification: "", type: 3 }, { certification: "12", type: 4 }] }] } };
      return { ok: true, json: async () => data };
    },
  });
  assert.equal((await api.veraAbout("series", "tt123")).certification, "15");
  assert.equal((await api.veraAbout("movie", "tt123")).certification, "12");
});
test("TMDB extracts season posters, networks, companies, clearLogo, and TVDB v4 acts as second fallback", { skip: !root }, async () => {
  const a = source.indexOf("      async veraAbout(type, id) {");
  const b = source.indexOf("      // Watch party", a);
  const tvdbCalls = [];
  const api = runWithApiKeys(`({${source.slice(a, b)}})`, {
    settings: { tmdbKey: "", tvdbKey: "tvdb-secret" }, AbortSignal,
    readCached: () => undefined, writeCached: () => {},
    fetch: async (url) => {
      tvdbCalls.push(url);
      if (url.includes("cinemeta")) return { ok: true, json: async () => ({ meta: { cast: ["Adam Scott"] } }) };
      if (url.includes("thetvdb.com/v4/login")) return { ok: true, json: async () => ({ data: { token: "jwt-1" } }) };
      if (url.includes("thetvdb.com/v4/search/remoteid/")) return { ok: true, json: async () => ({ data: [{ series: { id: 999 } }] }) };
      if (url.includes("thetvdb.com/v4/series/999/extended")) return {
        ok: true,
        json: async () => ({
          data: {
            artworks: [
              { type: 2, language: null, image: "https://artworks.thetvdb.com/p.jpg" },
              { type: 23, language: "eng", image: "https://artworks.thetvdb.com/logo.png" },
            ],
            seasons: [{ number: 1, type: { id: 1 }, image: "https://artworks.thetvdb.com/s1.jpg" }],
            characters: [{ personName: "Adam Scott", name: "Mark Scout", peopleType: "Actor", personImgURL: "https://artworks.thetvdb.com/adam.jpg" }],
            originalNetwork: { name: "Apple TV+", country: "usa" },
            contentRatings: [{ country: "usa", name: "TV-MA" }],
          },
        }),
      };
      return { ok: false };
    },
  });
  const out = await api.veraAbout("series", "tt11280740");
  assert.equal(out.heroPoster, "https://artworks.thetvdb.com/p.jpg");
  assert.equal(out.logo, "https://artworks.thetvdb.com/logo.png");
  assert.equal(out.seasonPosters["1"], "https://artworks.thetvdb.com/s1.jpg");
  assert.equal(out.cast[0].photo, "https://artworks.thetvdb.com/adam.jpg");
  assert.equal(out.networks[0].name, "Apple TV+");
  assert.equal(out.certification, "TV-MA");
  assert.ok(tvdbCalls.some((u) => u.includes("thetvdb.com/v4/login")));
});
function about(settings, respond) {
  const a = source.indexOf("      async veraAbout(type, id) {");
  const b = source.indexOf("      // Watch party", a);
  const calls = [], cache = new Map();
  const api = runWithApiKeys(`({${source.slice(a, b)}})`, {
    settings, AbortSignal,
    readCached: (k) => cache.get(k), writeCached: (k, v) => cache.set(k, v),
    fetch: async (url, init) => {
      calls.push({ url, init });
      const r = await respond(url, init);
      if (r === "throw") throw new Error("offline");
      return r && r.status ? { ok: false, status: r.status } : { ok: true, status: 200, json: async () => r };
    },
  });
  return { api, calls, cache };
}
test("anime: out.anime from TMDB's genre and language, AniList's main studio first, TMDB id kept", { skip: !root }, async () => {
  const { api, calls, cache } = about({ tmdbKey: "key" }, (url, init) => {
    if (url.includes("cinemeta")) return { meta: { name: "Frieren", cast: [] } };
    if (url.includes("/find/")) return { tv_results: [{ id: 7 }] };
    if (url.includes("/tv/7")) return {
      genres: [{ id: 16, name: "Animation" }], original_language: "ja", origin_country: ["JP"],
      credits: { cast: [] },
      networks: [{ id: 1, name: "Nippon TV" }],
      production_companies: [{ id: 10, name: "Aniplex", logo_path: "/a.png" }, { id: 11, name: "TOHO", logo_path: "/t.png" }, { id: 12, name: "Madhouse Inc." }],
    };
    if (url.includes("anilist")) {
      assert.match(JSON.parse(init.body).query, /studios\(isMain:true\)/);
      return { data: { Media: { studios: { nodes: [{ name: "MADHOUSE" }] } } } };
    }
    return { status: 404 };
  });
  const out = await api.veraAbout("series", "tt22248376");
  assert.equal(out.anime, true);
  assert.equal(out.companies[0].name, "Madhouse Inc.");
  assert.equal(out.companies[0].id, 12);
  assert.deepEqual([...out.companies].map((c) => c.id), [12, 10, 11]);
  assert.ok(calls.some((c) => c.url.includes("anilist")));
  assert.equal(cache.size, 1);
  assert.ok([...cache.keys()][0].startsWith("veraAbout:v7:"));
});
test("not anime: a western animation keeps TMDB's order and asks AniList nothing", { skip: !root }, async () => {
  const { api, calls } = about({ tmdbKey: "key" }, (url) => {
    if (url.includes("cinemeta")) return { meta: { name: "Arcane", cast: [] } };
    if (url.includes("/find/")) return { tv_results: [{ id: 8 }] };
    if (url.includes("/tv/8")) return {
      genres: [{ id: 16 }], original_language: "en", origin_country: ["US"], credits: { cast: [] },
      production_companies: [{ id: 1, name: "Riot Games" }, { id: 2, name: "Fortiche" }],
    };
    return { status: 404 };
  });
  const out = await api.veraAbout("series", "tt11126994");
  assert.equal(out.anime, false);
  assert.equal(out.companies[0].name, "Riot Games");
  assert.ok(!calls.some((c) => c.url.includes("anilist")));
});
test("TVDB or TVMaze failing keeps the answer only briefly, not for META_TTL; 404s cache normally", { skip: !root }, async () => {
  let tvdbDown = true;
  const { api, calls, cache } = about({ tmdbKey: "", tvdbKey: "tvdb" }, (url) => {
    if (url.includes("cinemeta")) return { meta: { cast: ["A"] } };
    if (url.includes("thetvdb.com/v4/login")) return tvdbDown ? "throw" : { data: { token: "jwt" } };
    if (url.includes("thetvdb.com/v4/search/remoteid/")) return { data: [] };
    return { status: 404 };
  });
  await api.veraAbout("series", "tt1");
  assert.equal(cache.size, 0);
  const n = calls.length;
  await api.veraAbout("series", "tt1");
  assert.equal(calls.length, n, "the short-lived copy answers the next ask");
  tvdbDown = false;
  await api.veraAbout("series", "tt2");
  assert.equal(cache.size, 1, "TVDB without a match and TVMaze's 404 still cache for long");
});
test("TVDB season posters come only from aired order", { skip: !root }, async () => {
  const { api } = about({ tmdbKey: "", tvdbKey: "tvdb" }, (url) => {
    if (url.includes("cinemeta")) return { meta: { cast: [] } };
    if (url.includes("thetvdb.com/v4/login")) return { data: { token: "jwt" } };
    if (url.includes("thetvdb.com/v4/search/remoteid/")) return { data: [{ series: { id: 5 } }] };
    if (url.includes("thetvdb.com/v4/series/5/extended")) return { data: { seasons: [
      { number: 1, type: { id: 2, type: "dvd" }, image: "https://artworks.thetvdb.com/dvd1.jpg" },
      { number: 1, type: { id: 1, type: "official" }, image: "https://artworks.thetvdb.com/aired1.jpg" },
      { number: 3, type: { id: 3, type: "absolute" }, image: "https://artworks.thetvdb.com/abs3.jpg" },
    ] } };
    return { status: 404 };
  });
  const out = await api.veraAbout("series", "tt3");
  assert.equal(out.seasonPosters["1"], "https://artworks.thetvdb.com/aired1.jpg");
  assert.equal(out.seasonPosters["3"], undefined);
});
