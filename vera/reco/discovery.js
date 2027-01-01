// Vera: single Discovery composition root & lifecycle hub (ADR-0004).
// Wires provider ports (anilist, tvdb), host port, and every vera/reco/* factory in dependency order,
// exposing clean domain handles plus cohesive lifecycle verbs (onAccountSwitch, onViewerSwitch, trimCaches).
import { resolveHost } from "./host.js";
import { createAnilistClient } from "./providers/anilist.js";
import { createTvdbClient } from "./providers/tvdb.js";
import { veraGenres } from "./genres.js";
import { veraVectors } from "./vector-search.js";
import { createWatch } from "./watch.js";
import { createCatalog } from "./catalog.js";
import { createTaste } from "./taste.js";
import { createTags } from "./tags.js";
import { createSignalStore } from "./signals.js";
import { createRecommendations } from "./for-you.js";
import { createBillboardPool } from "./billboard.js";
import { createMoreLike } from "./more-like.js";
import { createMoods } from "./moods.js";

function isHostArg(value) {
  return !!(value && typeof value === "object" && (
    value.__isVeraHost === true
    || (value.storage && value.local && value.viewer && typeof value.apiKey === "function")
  ));
}

export function createDiscovery(deps = {}) {
  const opts = isHostArg(deps) ? { host: deps } : (deps && typeof deps === "object" ? deps : {});
  const host = resolveHost(opts.host);
  const genres = opts.genres || veraGenres;
  const vectors = opts.vectors !== undefined ? opts.vectors : veraVectors;
  const search = opts.search || { TMDB_GENRE_NAMES: genres.TMDB_GENRE_NAMES };
  const ai = opts.ai !== undefined ? opts.ai : undefined;

  const anilist = opts.anilist || createAnilistClient({ host });
  const tvdb = opts.tvdb || createTvdbClient({ host });
  const watch = opts.watch || createWatch({ host, meta: () => search });
  const catalog = opts.catalog || createCatalog({
    host, search, genres, vectors,
    ...(opts.catalogEndpoint !== undefined ? { endpoint: opts.catalogEndpoint } : {}),
  });
  const taste = createTaste({ watch });
  const tags = createTags({ host, search, watch, genres, catalog, anilist, tvdb });
  const signals = createSignalStore({ host, taste, watch });
  const recs = createRecommendations({ host, search, tags, signals, taste, ai, genres, watch, catalog, vectors });
  const billboard = createBillboardPool({ host, search, recs, tags, ai, genres, taste, signals, catalog, vectors });
  const moreLike = createMoreLike({ host, search, recs, tags, ai, genres, taste, signals, catalog, vectors, anilist, tvdb });

  let moods = null;
  const attachMoods = (moodsFactory = null) => {
    const make = typeof moodsFactory === "function"
      ? moodsFactory
      : (typeof createMoods === "function" ? createMoods : null);
    if (!make) return null;
    moods = make({ host, search, recs, tags, ai, genres, taste, signals, catalog, vectors, anilist });
    return moods;
  };
  if (opts.includeMoods !== false) {
    attachMoods(opts.moodsFactory);
  }

  return {
    host,
    genres,
    vectors,
    anilist,
    tvdb,
    watch,
    catalog,
    taste,
    tags,
    signals,
    recs,
    billboard,
    moreLike,
    get moods() { return moods; },
    attachMoods,

    // Account switch: drop every in-memory cache, in-flight promise, credential token, and signal share from the outgoing account.
    onAccountSwitch() {
      if (watch && typeof watch.forget === "function") watch.forget();
      if (catalog && typeof catalog.forgetMoodSearches === "function") catalog.forgetMoodSearches();
      if (billboard && billboard.billboardCurating) billboard.billboardCurating.clear();
      // (a title page still loading then no longer saves its answer: more-like.js current())
      if (moreLike && moreLike.moreCache) moreLike.moreCache.clear();
      if (moods) {
        if (moods.moodRowsInFlight) moods.moodRowsInFlight.clear();
        if (moods.moodPools) {
          for (const st of moods.moodPools.values()) if (st) st.aborted = true;
          moods.moodPools.clear();
        }
      }
      if (signals && typeof signals.clearSignalShares === "function") signals.clearSignalShares();
      if (tvdb && typeof tvdb.invalidateJwt === "function") tvdb.invalidateJwt();
      if (search) {
        if (typeof search.clearEpisodeAliases === "function") search.clearEpisodeAliases();
        if ("librarySince" in search) search.librarySince = {};
        if ("librarySyncAsked" in search) search.librarySyncAsked = null;
      }
    },

    // Viewer switch within the same account: flush outgoing signals and abort per-viewer in-flight UI work.
    onViewerSwitch() {
      if (signals && typeof signals.flushForYouSignals === "function") signals.flushForYouSignals();
      if (billboard && billboard.billboardCurating) billboard.billboardCurating.clear();
      if (moods) {
        if (moods.moodRowsInFlight) moods.moodRowsInFlight.clear();
        if (moods.moodPools) {
          for (const st of moods.moodPools.values()) if (st) st.aborted = true;
          moods.moodPools.clear();
        }
      }
      if (watch) {
        watch.library = null;
        watch._marksCache = null;
      }
    },

    // Storage pressure / quota recovery: trim persisted TMDB & episode-alias caches.
    trimCaches() {
      if (recs && typeof recs.trimTmdbCache === "function") recs.trimTmdbCache();
      if (search && typeof search.trimEpisodeAliases === "function") search.trimEpisodeAliases();
    },
  };
}
