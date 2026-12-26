// Vera's real Search and Mood modules in a vm, with only the network and the page around them made up. Used by the
// description search tests (vector-client.test.mjs) and by the evaluation's Mood page (tools/catalog-eval).
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { createMoodAi } from "../ai/moods.js";
import { veraAdultTitleMarked } from "../core/adult-safety.js";
import { createOpenRouterClient } from "../ai/openrouter.js";
import { moduleScript } from "../module-script.mjs";
import { veraGenres } from "../reco/genres.js";
import { createTaste } from "../reco/taste.js";
import { veraVectors } from "../reco/vector-search.js";

const searchSource = readFileSync(new URL("../search/index.js", import.meta.url), "utf8");
export const ENDPOINT = "https://catalog.test";
export const LINE = "A lonely lighthouse keeper who slowly loses track of time";

export const imdb = (n) => `tt${String(n).padStart(7, "0")}`;
/** A title as the Worker answers it. */
export const item = (tmdbId, extra = {}) => ({
  media: "movie", tmdbId, catalogId: `movie:${tmdbId}`, imdbId: imdb(tmdbId), title: `Film ${tmdbId}`, year: 2019,
  releaseDate: "2019-03-01", posterPath: `/p${tmdbId}.jpg`, lang: "en", genreIds: [18], kwIds: [], tags: [], subgenres: [],
  score: 780, pop: 400, runtime: 100, scores: { tmdb: { r: 7.8, v: 900 } }, ...extra,
});
export const ok = (data) => ({ ok: true, status: 200, async json() { return data; } });
export const found = (items, extra = {}) => ok({ ok: true, mode: "hybrid", generation: "g1", counts: { vector: items.length, keywords: 0 }, items, ...extra });

/** Three pages of made-up dramas, well rated and popular. */
function madeUpTitles(media, params) {
  const page = Number(params.page) || 1;
  const base = (media === "movie" ? 1000 : 5000) + page * 100;
  return {
    page, total_pages: 3, total_results: 60,
    results: Array.from({ length: 20 }, (_, i) => ({
      id: base + i, title: `Film ${base + i}`, name: `Series ${base + i}`, poster_path: `/p${base + i}.jpg`, genre_ids: [18],
      release_date: "2021-05-01", first_air_date: "2021-05-01", original_language: "en", vote_average: 7.5, vote_count: 900 - i, popularity: 100 - i,
    })),
  };
}

/**
 * Vera's real Search and Moods with a made-up network. `describe(body, nth)` answers the description search,
 * `catalog(path)` the Worker's other routes, `discover(media, params)` TMDB's lists.
 */
export function moodApp({
  on = true, kids = 0, aiKey = "", vectors = veraVectors,
  describe = async () => found([item(90001), item(90002), item(90003)]),
  catalog = async () => ok({ items: [], more: false }),
  discover = madeUpTitles,
  imdbOf = (media, id) => imdb(id),
} = {}) {
  let viewer = { id: "v1", stremioId: "s1", kids };
  const storeData = new Map(), disk = new Map();
  const settings = { tmdbKey: "k", veraOpenRouterKey: aiKey, veraVectorMoods: on };
  const posts = [], requests = [];
  const ctx = vm.createContext({
    veraAdultTitleMarked,
    URL, Date, Math, JSON, Promise, Number, Set, Map, Array, Object, String, RegExp, Error, AbortSignal, setTimeout, clearTimeout, console,
    settings,
    localStorage: { getItem: (k) => disk.get(k) ?? null, setItem: (k, v) => disk.set(k, String(v)), removeItem: (k) => disk.delete(k) },
    store: { get: (k, d = null) => (storeData.has(k) ? storeData.get(k) : d), set: (k, v) => storeData.set(k, v) },
    viewers: { key: (k) => `${k}:${viewer.id}`, current: () => viewer },
    restrict: { kidsAge: () => viewer.kids || 0 },
    apiKey: (k) => String(settings[k] || "").trim(),
    log() {},
    core: () => ({ getState: async () => ({ profile: { addons: [] } }) }),
    api: { phone: { veraKeep: async (list) => list } },
    viewerLibrary: { on: () => false, _rawRead: () => new Map(), mine: () => true },
    veraWatch: { episodic: () => false, shared: () => false, marks: () => ({}), settle: () => ({}), fill: async () => {} },
    forYou: { history: () => [] },
    homeLayout: { save() {} },
    fetch: async (url, opts = {}) => {
      const u = new URL(url);
      requests.push(`${opts.method || "GET"} ${u.pathname}`);
      if (u.origin !== ENDPOINT) return { ok: false, status: 404, async json() { return null; } };
      if (u.pathname === "/v1/moods/search") {
        posts.push({ url: String(url), body: JSON.parse(opts.body), headers: opts.headers });
        return describe(JSON.parse(opts.body), posts.length);
      }
      return catalog(u.pathname + u.search);
    },
  });
  ctx.veraGenres = veraGenres;
  ctx.handedVectors = vectors;
  ctx.veraTaste = createTaste({ watch: ctx.veraWatch });
  // The real AI client with no key: anything it tried to send would throw.
  const client = createOpenRouterClient({ settings, storage: ctx.localStorage, fetch: async () => { throw new Error("no OpenRouter key, no request"); }, refreshSettings() {} });
  ctx.veraAi = Object.assign(Object.create(client), createMoodAi({ client, genres: veraGenres }));
  vm.runInContext(`${searchSource}\n;globalThis.veraSearch = veraSearch;`, ctx);
  ctx.veraSearch.get = async (path, params = {}) => {
    if (/^genre\/(movie|tv)\/list$/.test(path)) return { genres: [{ id: 18, name: "Drama" }, { id: 35, name: "Comedy" }] };
    const ext = path.match(/^(movie|tv)\/(\d+)\/external_ids$/);
    if (ext) return { imdb_id: imdbOf(ext[1], Number(ext[2])) };
    const m = path.match(/^discover\/(movie|tv)$/);
    return m ? discover(m[1], params) : { results: [] };
  };
  vm.runInContext(`${moduleScript(["vera/reco/tmdb-keywords.js", "vera/reco/tags.js", "vera/reco/vector-search.js", "vera/reco/catalog.js", "vera/reco/mood-sources.js", "vera/reco/moods.js"])}
globalThis.veraTags = createTags({ search: veraSearch, watch: veraWatch, genres: veraGenres });
globalThis.veraRecs = {
  tasteSnapshot: () => ({ topGenreIds: [], clusters: [], multiLangs: [], watched: [], excludeTmdbKeys: new Set(), dismissedImdbIds: new Set() }),
  viewerTaste: () => ({}), activeBillboardIds: () => [], cachedForYouIds: () => null, demoteCrossRow: (items) => items,
};
globalThis.veraMoodSources = createMoodSources({ search: veraSearch, tags: veraTags, genres: veraGenres });
globalThis.veraCatalog = createCatalog({ search: veraSearch, genres: veraGenres, endpoint: "${ENDPOINT}", vectors: globalThis.handedVectors });
globalThis.veraMood = createMoods({ search: veraSearch, recs: veraRecs, tags: veraTags, ai: veraAi, genres: veraGenres, taste: veraTaste, sources: veraMoodSources, catalog: veraCatalog, vectors: globalThis.handedVectors });`, ctx);

  const app = {
    ctx, posts, requests, settings, storeData, moods: ctx.veraMood, catalog: ctx.veraCatalog,
    setViewer: (v) => { viewer = v; },
    consent: (yes = true) => app.moods.setMoodSearchConsent(yes),
    make: async (line = LINE, opts = null, type = "movie") => (await app.moods.createCustomMood(line, "Mine", type, false, opts)).mood,
    async browse(mood, page = 1, extra = {}) {
      const filter = app.moods.moodToFilter(app.moods.moodById(mood.id) || mood);
      const res = await ctx.veraSearch.browse({ ...filter.base, type: filter.type, ...extra }, page);
      return res.items.map((x) => x.id);
    },
  };
  return app;
}
