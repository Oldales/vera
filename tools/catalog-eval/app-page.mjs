// The first page a viewer would get: the app's real Mood code over the frozen sample, with and without the
// description search. The route's own list isn't that page: the app merges it with the Mood's other sources and
// ranks everything again by rating, genre and tags.
//
// The catalog's answers come from the real Worker. TMDB's "discover" is stood in for by the same filters over the
// sample's own TMDB votes and popularity, so it only ever offers titles of the sample.

import { moodApp } from "../../vera/test/mood-app.mjs";

const PAGE = 20;
const list = (v, by) => String(v).split(by).map(Number);

/** What TMDB's discover would answer from the sample. A filter it doesn't know is an error, not ignored. */
export function discoverFrom(rows) {
  const within = (value, v, up) => value != null && value !== "" && (up ? value <= v : value >= v);
  const any = (have, v) => (String(v).includes("|") ? list(v, "|").some((x) => have.includes(x)) : list(v, ",").every((x) => have.includes(x)));
  const rules = {
    with_genres: (t, v) => any(t.genreIds, v),
    without_genres: (t, v) => !list(v, /[,|]/).some((g) => t.genreIds.includes(g)),
    with_keywords: (t, v) => any(t.kwIds, v),
    without_keywords: (t, v) => !list(v, /[,|]/).some((k) => t.kwIds.includes(k)),
    with_original_language: (t, v) => String(v).split("|").includes(t.lang),
    "with_runtime.gte": (t, v) => within(t.runtime, Number(v)),
    "with_runtime.lte": (t, v) => within(t.runtime, Number(v), true),
    "vote_average.gte": (t, v) => within(t.scores.tmdb?.r, Number(v)),
    "vote_count.gte": (t, v) => within(t.scores.tmdb?.v ?? 0, Number(v)),
    "vote_count.lte": (t, v) => within(t.scores.tmdb?.v ?? 0, Number(v), true),
    "primary_release_date.gte": (t, v) => within(t.releaseDate, v),
    "primary_release_date.lte": (t, v) => within(t.releaseDate, v, true),
    "first_air_date.gte": (t, v) => within(t.releaseDate, v),
    "first_air_date.lte": (t, v) => within(t.releaseDate, v, true),
  };
  const ignored = new Set(["page", "sort_by", "include_adult", "language", "region", "include_null_first_air_dates", "watch_region"]);
  const orders = { "popularity.desc": (t) => t.pop, "vote_average.desc": (t) => t.scores.tmdb?.r ?? 0, "vote_count.desc": (t) => t.scores.tmdb?.v ?? 0 };
  return (media, params) => {
    const filters = Object.entries(params).filter(([name, v]) => !ignored.has(name) && v !== undefined && v !== "");
    for (const [name] of filters) if (!rules[name]) throw new Error(`discover: no stand-in for ${name}`);
    const order = orders[params.sort_by || "popularity.desc"];
    if (!order) throw new Error(`discover: no stand-in for ${params.sort_by}`);
    const found = rows.filter((t) => t.media === media && filters.every(([name, v]) => rules[name](t, v)))
      .sort((a, b) => order(b) - order(a) || a.tmdbId - b.tmdbId);
    const page = Number(params.page) || 1;
    return {
      page, total_pages: Math.ceil(found.length / PAGE), total_results: found.length,
      results: found.slice((page - 1) * PAGE, page * PAGE).map((t) => ({
        id: t.tmdbId, [media === "movie" ? "title" : "name"]: t.title, poster_path: t.poster ? `/${media}-${t.tmdbId}.jpg` : null,
        genre_ids: t.genreIds, original_language: t.lang, overview: t.overview || "",
        [media === "movie" ? "release_date" : "first_air_date"]: t.releaseDate || "",
        vote_average: t.scores.tmdb?.r ?? 0, vote_count: t.scores.tmdb?.v ?? 0, popularity: (t.pop || 0) * 0.12,
      })),
    };
  };
}

/** The prompt's filters as the app's own controls say them. The app has no exact minutes: "short" is under 90. */
function controlsOf(filters) {
  const genres = {};
  for (const g of filters.genres ? list(filters.genres, ",") : []) genres[g] = 1;
  for (const g of filters.excludeGenres ? list(filters.excludeGenres, ",") : []) genres[g] = -1;
  return {
    type: { movie: "movie", tv: "series" }[filters.media] || "all",
    extra: {
      ...(Object.keys(genres).length ? { genres, viewerGenres: genres } : {}),
      ...(filters.runtimeMax ? { length: "short" } : {}),
    },
  };
}

/** The rules a title on the app's page has to keep: the prompt's, with the app's own "short". */
export const appFilters = (filters) => (filters.runtimeMax ? { ...filters, runtimeMax: "89" } : filters);

/** @returns {(prompt, {on, vectors?}) => Promise<string[]>} the catalog IDs of page one, in order. */
export function appPages(pilot) {
  const { rows } = pilot.sample;
  const byImdb = new Map(rows.filter((r) => r.imdbId).map((r) => [r.imdbId, r.catalogId]));
  const imdbOf = new Map(rows.map((r) => [r.catalogId, r.imdbId]));
  const discover = discoverFrom(rows);
  const kept = new Map();
  const answer = async (path, body) => {
    const key = JSON.stringify([path, body]);
    if (!kept.has(key)) kept.set(key, pilot.ask(path, body));
    const { status, json } = await kept.get(key);
    return { ok: status === 200, status, async json() { return structuredClone(json); } };
  };
  const once = async (prompt, { on, vectors }, strict) => {
    const app = moodApp({
      on, ...(vectors ? { vectors } : {}), discover,
      describe: (body) => answer("/v1/moods/search", body),
      catalog: (path) => answer(path),
      imdbOf: (media, id) => imdbOf.get(`${media}:${id}`) ?? null,
    });
    app.consent();
    const { type, extra } = controlsOf(prompt.filters);
    const mood = await app.make(prompt.text, null, type);
    const ids = await app.browse(mood, 1, extra);
    const asked = [...app.catalog.moodSearchLog()];
    if (strict && (asked.length !== (on ? 1 : 0) || asked.some((e) => !e.ok))) throw new Error(`${prompt.id}: the app's search went ${JSON.stringify(asked)}`);
    return ids.map((id) => byImdb.get(id) || id);
  };
  return async (prompt, options) => {
    // Once to fill `kept`, so a slow first embedding never reads as a late answer.
    await once(prompt, options, false);
    await Promise.all(kept.values());
    return once(prompt, options, true);
  };
}
