import assert from "node:assert/strict";
import test from "node:test";
import { veraStreamAdultVerdict } from "../../picker/normalize.js";
import { createTestHost } from "../../reco/host.js";
import { createMoods } from "../../reco/moods.js";
import { veraSearchTmdb } from "../../search/tmdb.js";

test("a scalar or linked adult genre blocks a neutral stream with 18+ off", () => {
  const verdict = (meta) => veraStreamAdultVerdict({ url: "https://fixture.invalid/Fixture.mkv" },
    { name: "Fixture", type: "movie", ...meta }, { allowAdult: false });
  for (const meta of [{ genre: "Adult" }, { genres: "Porn" }, { genres: ["Pornography"] },
    { genre: { name: "NSFW" } }, { links: [{ category: "Genres", name: "Pornographic" }] }]) {
    assert.equal(verdict(meta), "deny");
  }
  assert.equal(verdict({ genres: ["Adult Swim", "Adult Animation", "Young Adult", "Family"] }), "allow");
});

test("poster fallbacks skip adult addons before fetching, including after a cached opt-in", async (t) => {
  const addon = { transportUrl: "https://marked.example/manifest.json", manifest: {
    resources: ["meta"], types: ["movie"], behaviorHints: { adult: true },
  } };
  let enabled = false, calls = 0;
  const poster = "https://fixture.invalid/poster.jpg";
  const stubs = {
    apiKey: () => "",
    metadataSource: { url: () => "https://marked.example/meta/movie/tt99999999.json" },
    core: () => ({ getState: async () => ({ profile: { addons: [addon] } }) }),
    fetch: async () => { calls++; return { ok: true, json: async () => ({ meta: { poster } }) }; },
  };
  for (const [key, value] of Object.entries(stubs)) {
    const prior = globalThis[key];
    t.after(() => { if (prior === undefined) delete globalThis[key]; else globalThis[key] = prior; });
    globalThis[key] = value;
  }
  const search = { ...veraSearchTmdb, allowAdult: () => enabled, posters: new Map(), POSTER_BUDGET: 2000, PLACEHOLDER: /placeholder/ };
  const get = () => search.poster("movie", "tt99999999");
  assert.deepEqual(await get(), { poster: null });
  assert.equal(calls, 0);
  enabled = true;
  assert.deepEqual(await get(), { poster });
  enabled = false;
  assert.deepEqual(await get(), { poster: null });
  assert.equal(calls, 1);
});

test("person, logo and poster helpers recheck a marked result on cache hits and opt-out", async (t) => {
  const previous = globalThis.apiKey;
  globalThis.apiKey = () => "fixture";
  t.after(() => {
    if (previous === undefined) delete globalThis.apiKey;
    else globalThis.apiKey = previous;
  });
  let enabled = false;
  const marked = { id: 77, adult: true, name: "Fixture", biography: "Hidden", profile_path: "/p.jpg", poster_path: "/film.jpg" };
  const search = {
    ...veraSearchTmdb,
    allowAdult: () => enabled,
    posters: new Map(), logosKept: new Map(), personCache: new Map(), POSTER_BUDGET: 2000,
    tmdbFind: async () => ({ movie_results: [marked] }),
    get: async (path) => {
      if (path.startsWith("find/")) return { movie_results: [marked] };
      if (path.endsWith("/images")) return { logos: [{ file_path: "/l.png" }] };
      return marked;
    },
  };
  const person = () => search.personInfo(77, "Fixture");
  const logo = () => search.logos("movie", "tt77");
  const poster = () => search.poster("movie", "tt77");
  assert.equal(await person(), null);
  assert.deepEqual(await logo(), { logos: [] });
  assert.deepEqual(await poster(), { poster: null });
  enabled = true;
  assert.equal((await person()).bio, "Hidden");
  assert.equal((await logo()).logos.length, 1);
  assert.match((await poster()).poster, /film\.jpg$/);
  enabled = false;
  assert.equal(await person(), null);
  assert.deepEqual(await logo(), { logos: [] });
  assert.deepEqual(await poster(), { poster: null });
  enabled = true;
  search.personCache.clear();
  const late = [person(), search.poster("movie", "tt78"), search.logos("movie", "tt78")];
  enabled = false;
  assert.deepEqual(await Promise.all(late), [null, { poster: null }, { logos: [] }]);
});

test("Mood seed search and prompt resolution drop late marks after opt-out and keep clean siblings", async () => {
  const host = createTestHost({ viewer: { id: "v" }, apiKeys: { tmdbKey: "fixture" } });
  const results = [
    { id: 1, media_type: "movie", title: "Marked", behaviorHints: { adult: true } },
    { id: 2, media_type: "movie", title: "Clean" },
  ];
  const moods = createMoods({ host, ai: {}, search: {
    get: async () => ({ results }),
    imdb: async (_media, id) => "tt9999990" + id,
  } });
  moods.setAdultContent(true);
  assert.equal((await moods.searchMoodSeeds("Test")).items.length, 2);
  const manual = moods.searchMoodSeeds("Test");
  const prompt = moods._resolvePromptSeeds(["Test"]);
  moods.setAdultContent(false);
  assert.deepEqual((await manual).items.map((x) => x.name), ["Clean"]);
  assert.deepEqual(await prompt, []);
  assert.deepEqual((await moods._resolvePromptSeeds(["Test"])).map((x) => x.title), ["Clean"]);
});
