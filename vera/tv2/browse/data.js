// Vera TV2 Browse — Filter/genre constants, URL & spec normalization, chips, local filtering, and page fetching.
if (typeof __VERA_TARGET__ === "undefined" || __VERA_TARGET__ === "tv") {
(function () {
  "use strict";
  if (typeof VERA_TV2 === "undefined" || !VERA_TV2) return;
  const parts = (VERA_TV2._parts = VERA_TV2._parts || {});

  const TYPES = ["All", "Films", "Series"];
  const TYPE_IDS = ["all", "movie", "series"];
  const SORTS = [
    { id: "popular", label: "Popular" },
    { id: "newest", label: "Newest" },
    { id: "rated", label: "Top rated" },
  ];
  const YEAR_RANGES = [
    { label: "All years", from: 0, to: 9999, decades: [] },
    { label: "2020s", from: 2020, to: 2029, decades: [2020] },
    { label: "2010s", from: 2010, to: 2019, decades: [2010] },
    { label: "2000s", from: 2000, to: 2009, decades: [2000] },
    { label: "1990s", from: 1990, to: 1999, decades: [1990] },
    { label: "Older", from: 0, to: 1989, decades: [1900, 1930, 1940, 1950, 1960, 1970, 1980] },
  ];
  const RATINGS = [
    { label: "Any", value: 0 },
    { label: "6+", value: 6 },
    { label: "7+", value: 7 },
    { label: "8+", value: 8 },
  ];
  const FALLBACK_GENRES = [
    "Action", "Adventure", "Animation", "Comedy", "Crime",
    "Documentary", "Drama", "Family", "Fantasy", "History",
    "Horror", "Mystery", "Romance", "Sci-Fi", "Thriller", "War", "Western",
  ];
  const TMDB_GENRE_ID = {
    action: 28, adventure: 12, animation: 16, comedy: 35, crime: 80,
    documentary: 99, drama: 18, family: 10751, fantasy: 14, history: 36,
    horror: 27, music: 10402, mystery: 9648, romance: 10749, "sci-fi": 878,
    "science fiction": 878, "tv movie": 10770, thriller: 53, war: 10752, western: 37,
  };
  const TMDB_GENRE_NAME = {
    28: "Action", 12: "Adventure", 16: "Animation", 35: "Comedy", 80: "Crime",
    99: "Documentary", 18: "Drama", 10751: "Family", 14: "Fantasy", 36: "History",
    27: "Horror", 10402: "Music", 9648: "Mystery", 10749: "Romance", 878: "Sci-Fi",
    10770: "TV Movie", 53: "Thriller", 10752: "War", 37: "Western",
    10759: "Action", 10765: "Sci-Fi", 10768: "War",
  };
  const TV_GENRE_ID = { 28: 10759, 12: 10759, 878: 10765, 14: 10765, 10752: 10768 };
  const COLS = 6;
  const MAX_EMPTY_PAGE_HOPS = 3;
  const NEEDS_TMDB_MSG = "Add a TMDB key in Vera settings to browse this";

  const freshFilters = () => ({ genres: {}, from: 0, to: 9999, decades: [], rating: 0, hideWatched: false });

  function normalizeGenreMap(rawGenres) {
    const out = {};
    if (!rawGenres || typeof rawGenres !== "object") return out;
    for (const [k, v] of Object.entries(rawGenres)) {
      if (!v) continue;
      out[TMDB_GENRE_NAME[k] || String(k)] = v > 0 ? 1 : -1;
    }
    return out;
  }

  const cloneFilters = (f) => ({
    genres: normalizeGenreMap(f && f.genres),
    from: (f && Number(f.from)) || 0,
    to: (f && Number(f.to)) || 9999,
    decades: Array.isArray(f && f.decades) ? [...f.decades] : [],
    rating: (f && Number(f.rating)) || 0,
    hideWatched: !!(f && f.hideWatched),
  });

  function extractId(val) {
    if (typeof val === "number") return Number.isFinite(val) && val > 0 ? val : null;
    if (typeof val === "string") {
      const s = val.trim();
      return /^\d+$/.test(s) ? Number(s) : null;
    }
    if (val && typeof val === "object") return extractId(val.id);
    return null;
  }

  function safeDecode(s) {
    try { return decodeURIComponent(String(s || "")); } catch (_) { return String(s || ""); }
  }

  function parseDiscoverHref(href) {
    const out = { catalog: null, type: null, genre: null, sort: null };
    if (!href || typeof href !== "string") return out;
    const qIdx = href.indexOf("?");
    const pathPart = qIdx >= 0 ? href.slice(0, qIdx) : href;
    const queryPart = qIdx >= 0 ? href.slice(qIdx + 1) : "";
    const m = /^#?\/?discover\/([^/]+)\/([^/]+)\/([^/?#]+)/i.exec(pathPart.trim());
    if (m) {
      const base = safeDecode(m[1]);
      const rawType = safeDecode(m[2]);
      const id = safeDecode(m[3]);
      if (base && rawType && id) {
        out.catalog = `${base}|${rawType}|${id}`;
        out.type = rawType === "movie" ? "movie"
          : (rawType === "series" || rawType === "anime" || rawType === "tv" || rawType === "channel") ? "series"
          : "all";
      }
    }
    if (queryPart) {
      for (const pair of queryPart.split("&")) {
        if (!pair) continue;
        const eq = pair.indexOf("=");
        const k = safeDecode(eq >= 0 ? pair.slice(0, eq) : pair).trim().toLowerCase();
        const v = safeDecode(eq >= 0 ? pair.slice(eq + 1) : "").trim();
        if (!v) continue;
        if (k === "genre" && !/^all$/i.test(v)) out.genre = v;
        else if (k === "type" && (v === "movie" || v === "series" || v === "all")) out.type = v;
        else if (k === "sort" && (v === "popular" || v === "newest" || v === "rated")) out.sort = v;
      }
    }
    return out;
  }

  function yearsLabel(f) {
    if (!f || (!f.from && (!f.to || f.to >= 9999))) return "All years";
    if (f.to === 1989 && (!f.from || f.from === 1900)) return "Older";
    const match = YEAR_RANGES.find((r) => r.from === f.from && r.to === f.to);
    if (match) return match.label;
    if (!f.from && f.to && f.to < 9999) return `Up to ${f.to}`;
    return `${f.from}–${f.to}`;
  }

  function sortLabel(id) {
    return (SORTS.find((s) => s.id === id) || SORTS[0]).label;
  }

  function countLabel(n, fallbackLen) {
    const count = Number.isFinite(n) && n > 0 ? n : fallbackLen;
    if (count >= 20001) return "20,000+ titles";
    if (count === 1) return "About 1 title";
    return `About ${count.toLocaleString()} titles`;
  }

  function normalizeItem(raw) {
    if (!raw) return null;
    const id = String(raw.id || raw.imdb_id || raw.tmdbId || "");
    if (!id) return null;
    const type = raw.type === "movie" || raw.type === "film" ? "movie" : "series";
    const yearRaw = raw.year || raw.releaseInfo || (raw.release_date || raw.first_air_date || "").slice(0, 4);
    const year = String(yearRaw || "").replace(/[^0-9].*$/, "");
    const ratingNum = Number(raw.imdbRating || raw.rating || raw.vote_average || 0);
    return {
      id,
      type,
      name: String(raw.name || raw.title || ""),
      year,
      poster: raw.poster || (raw.poster_path ? `https://image.tmdb.org/t/p/w342${raw.poster_path}` : ""),
      background: raw.background || (raw.backdrop_path ? `https://image.tmdb.org/t/p/w780${raw.backdrop_path}` : ""),
      logo: raw.logo || "",
      rating: Number.isFinite(ratingNum) && ratingNum > 0 ? ratingNum.toFixed(1) : "",
      rt: raw.rt || "",
      runtime: raw.runtime || "",
      description: String(raw.description || raw.overview || ""),
      genres: Array.isArray(raw.genres) ? raw.genres : [],
      watched: !!raw.watched,
      inList: !!raw.inList,
      progress: Number(raw.progress || 0),
      raw,
    };
  }

  function toSearchGenres(genres, type, forTmdb) {
    const out = {};
    for (const [k, v] of Object.entries(genres || {})) {
      if (!v) continue;
      const dir = v > 0 ? 1 : -1;
      if (!forTmdb) {
        out[TMDB_GENRE_NAME[k] || String(k)] = dir;
        continue;
      }
      let id = /^\d+$/.test(String(k)) ? Number(k) : TMDB_GENRE_ID[String(k).toLowerCase()];
      if (id && type === "series" && TV_GENRE_ID[id]) id = TV_GENRE_ID[id];
      out[id != null ? String(id) : String(k)] = dir;
    }
    return out;
  }

  parts.BROWSE_CONSTANTS = { TYPES, TYPE_IDS, SORTS, YEAR_RANGES, RATINGS, FALLBACK_GENRES, COLS, MAX_EMPTY_PAGE_HOPS, NEEDS_TMDB_MSG };
  parts.browseFreshFilters = freshFilters;
  parts.browseCloneFilters = cloneFilters;

  parts.createBrowseData = function createBrowseData({ state, isKidsViewer, reload }) {
    const availableTabs = () => state.context?.moodTypes || [0, 1, 2];

    function buildChips() {
      const chips = [];
      const mood = !!state.context?.mood;
      const base = state.base.filters;
      if (state.tab !== (mood ? state.base.tab : 0)) chips.push({ kind: "tab", label: TYPES[state.tab] });
      for (const [g, v] of Object.entries(state.filters.genres || {})) {
        if (mood && base.genres[g] === v) continue;
        if (v > 0) chips.push({ kind: "genre", genre: g, label: g });
        else if (v < 0) chips.push({ kind: "genre", genre: g, label: `Not ${g}` });
      }
      const yl = yearsLabel(state.filters);
      if (yl !== "All years" && (!mood || yl !== yearsLabel(base))) chips.push({ kind: "years", label: yl });
      if (state.filters.rating > (mood ? base.rating : 0)) chips.push({ kind: "rating", label: `${state.filters.rating}+` });
      if (state.filters.hideWatched !== (mood ? base.hideWatched : false)) {
        chips.push({ kind: "hideWatched", label: state.filters.hideWatched ? "Hide watched" : "Show watched" });
      }
      return chips;
    }

    function removeChip(chip) {
      if (!chip) return;
      const mood = !!state.context?.mood;
      const base = mood ? state.base.filters : freshFilters();
      if (chip.kind === "tab") state.tab = mood ? state.base.tab : 0;
      else if (chip.kind === "genre") {
        if (base.genres[chip.genre]) state.filters.genres[chip.genre] = base.genres[chip.genre];
        else delete state.filters.genres[chip.genre];
      } else if (chip.kind === "years") {
        state.filters.from = base.from;
        state.filters.to = base.to;
        state.filters.decades = [...base.decades];
      } else if (chip.kind === "rating") state.filters.rating = base.rating;
      else if (chip.kind === "hideWatched") state.filters.hideWatched = base.hideWatched;
      reload(true);
    }

    function resetToBase() {
      state.tab = state.base.tab || 0;
      state.sort = state.base.sort || "popular";
      state.rankForYou = !!state.base.rankForYou;
      state.filters = cloneFilters(state.base.filters);
      reload(true);
    }

    function clearAllFilters() {
      resetToBase();
    }

    function filterLocalItems(list) {
      const f = state.filters;
      const inc = Object.keys(f.genres || {}).filter((g) => f.genres[g] > 0);
      const exc = Object.keys(f.genres || {}).filter((g) => f.genres[g] < 0);
      const adultOn = typeof veraSearch !== "undefined" && veraSearch && typeof veraSearch.allowAdult === "function" && veraSearch.allowAdult() === true;
      const out = list.filter((it) => {
        if (!it) return false;
        // (these lists come straight from an addon: AdultSafetySpec.lean section 13)
        if (!adultOn && veraAdultTitleMarked(it.raw)) return false;
        if (state.tab === 1 && it.type !== "movie") return false;
        if (state.tab === 2 && it.type !== "series") return false;
        const yr = parseInt(it.year, 10) || 0;
        if (f.from && yr && yr < f.from) return false;
        if (f.to && f.to < 9999 && yr && yr > f.to) return false;
        const rat = parseFloat(it.rating) || 0;
        if (f.rating && rat < f.rating) return false;
        if (f.hideWatched && it.watched) return false;
        const gs = (it.genres || []).map((x) => String(x).toLowerCase());
        if (inc.length && !inc.some((g) => gs.includes(g.toLowerCase()))) return false;
        if (exc.some((g) => gs.includes(g.toLowerCase()))) return false;
        return true;
      });
      if (state.sort === "newest") out.sort((a, b) => (parseInt(b.year, 10) || 0) - (parseInt(a.year, 10) || 0));
      else if (state.sort === "rated") out.sort((a, b) => (parseFloat(b.rating) || 0) - (parseFloat(a.rating) || 0));
      return out;
    }

    function isScopedRequest() {
      const ctx = state.context;
      if (ctx && ctx.catalog) return false;
      if (ctx && (
        ctx.kind === "mood" || ctx.from === "Mood" || !!ctx.mood ||
        ctx.kind === "brand" || ctx.kind === "network" || ctx.kind === "company" || ctx.kind === "studio" ||
        ctx.from === "Network" || ctx.from === "Production" ||
        ctx.kind === "person" || ctx.from === "Person" ||
        ctx.kind === "genre" || ctx.from === "Genre" ||
        extractId(ctx.company) || extractId(ctx.network) || ctx.brandLookup ||
        (ctx.person && (extractId(ctx.person.id) || String(ctx.person.name || "").trim()))
      )) return true;
      return Object.values(state.filters.genres || {}).some((v) => v !== 0);
    }

    async function fetchPage(page) {
      const hasTmdb = !!(typeof apiKey === "function" ? apiKey("tmdbKey") : typeof settings !== "undefined" && (settings.tmdbKey || "").trim());
      const hasVeraSearch = typeof veraSearch !== "undefined" && veraSearch && typeof veraSearch.browse === "function";
      const ctx = state.context;
      const catalog = ctx && ctx.catalog ? ctx.catalog : null;
      const scoped = isScopedRequest();
      const companyId = extractId(ctx && ctx.company);
      const networkId = extractId(ctx && ctx.network);
      const personSpec = ctx && ctx.person
        ? (typeof ctx.person === "object"
          ? { ...(extractId(ctx.person.id) ? { id: extractId(ctx.person.id) } : {}), ...(ctx.person.name ? { name: String(ctx.person.name) } : {}) }
          : (extractId(ctx.person) ? { id: extractId(ctx.person), name: (ctx && ctx.name) || "" } : { name: String(ctx.person) }))
        : null;

      if (!hasTmdb && scoped && !catalog && (page <= 1 || !hasVeraSearch)) {
        return { items: [], total: 0, hasMore: false, needsTmdb: true, error: NEEDS_TMDB_MSG };
      }

      if (hasVeraSearch) {
        const type = state.tab === 0 ? "all" : state.tab === 1 ? "movie" : "series";
        const sort = state.sort === "newest" ? "newest" : state.sort === "rated" ? "rated" : "popular";
        if (page <= 1 || state.tmdbGenres == null) state.tmdbGenres = hasTmdb && !catalog;
        const useTmdbGenres = state.tmdbGenres;
        const isMoodCtx = !!(ctx && (ctx.kind === "mood" || ctx.from === "Mood" || ctx.mood));
        let raw;
        if (isMoodCtx && typeof veraSearch.moodToFilter === "function") {
          const baseRawG = (state.base && state.base.filters && state.base.filters.genres) || {};
          const curRawG = (state.filters && state.filters.genres) || {};
          const diffRawG = {};
          for (const [k, v] of Object.entries(curRawG)) {
            if (v && baseRawG[k] !== v) diffRawG[k] = v;
          }
          const viewerGenres = toSearchGenres(diffRawG, type, useTmdbGenres);
          const moodBase = {
            ...(ctx.moodSource || (ctx.mood && typeof ctx.mood === "object" ? ctx.mood : {})),
            id: (ctx.mood && ctx.mood.id) || ctx.id || "",
            name: (ctx.mood && ctx.mood.name) || ctx.name || "",
            line: (ctx.mood && ctx.mood.line) || ctx.line || ctx.name || "",
            light: (ctx.mood && ctx.mood.light) || ctx.color || ctx.light || "#9ad5ca",
            custom: !!((ctx.mood && ctx.mood.custom) || ctx.custom),
            rating: Math.max(Number(state.filters.rating) || 0, Number(ctx.moodSource && ctx.moodSource.rating) || 0),
            ...(Array.isArray(state.filters.decades) && state.filters.decades.length ? { decades: [...state.filters.decades] } : {}),
            ...(ctx.anyGenres ? { anyGenres: [...ctx.anyGenres] } : {}),
            ...(ctx.keywords ? { keywords: [...ctx.keywords] } : {}),
            ...(ctx.languages && ctx.languages.length ? { languages: [...ctx.languages] } : {}),
          };
          const mf = veraSearch.moodToFilter(moodBase, type, sort, state.rankForYou, isKidsViewer());
          const mfBase = (mf && mf.base) || {};
          raw = {
            type: (mf && mf.type) || type,
            genres: mfBase.genres || {},
            ...(Object.keys(viewerGenres).length ? { viewerGenres } : {}),
            sort: (mf && mf.sort) || sort,
            decades: Array.isArray(mfBase.decades) ? [...mfBase.decades] : [...(state.filters.decades || [])],
            rating: mfBase.rating ?? (state.filters.rating || 0),
            hideWatched: !!state.filters.hideWatched,
            mood: mfBase.mood || ctx.mood || null,
            person: personSpec,
            company: companyId,
            network: networkId,
            brandLookup: (ctx && ctx.brandLookup) || null,
            catalog,
            ...(mfBase.anyGenres ? { anyGenres: [...mfBase.anyGenres] } : {}),
            ...(mfBase.keywords ? { keywords: [...mfBase.keywords] } : {}),
            ...(ctx.recentDays ? { recentDays: ctx.recentDays } : {}),
            ...(ctx.maxVotes ? { maxVotes: ctx.maxVotes } : {}),
            ...(ctx.length && ctx.length !== "any" ? { length: ctx.length } : {}),
            ...(Array.isArray(mfBase.languages) && mfBase.languages.length ? { languages: [...mfBase.languages] } : {}),
          };
        } else {
          raw = {
            type,
            genres: toSearchGenres(state.filters.genres, type, useTmdbGenres),
            sort,
            decades: [...(state.filters.decades || [])],
            rating: state.filters.rating || 0,
            hideWatched: !!state.filters.hideWatched,
            person: personSpec,
            company: companyId,
            network: networkId,
            brandLookup: (ctx && ctx.brandLookup) || null,
            catalog,
            ...(ctx && ctx.mood ? { mood: ctx.mood } : {}),
            ...(ctx && ctx.anyGenres ? { anyGenres: [...ctx.anyGenres] } : {}),
            ...(ctx && ctx.keywords ? { keywords: [...ctx.keywords] } : {}),
            ...(ctx && ctx.recentDays ? { recentDays: ctx.recentDays } : {}),
            ...(ctx && ctx.maxVotes ? { maxVotes: ctx.maxVotes } : {}),
            ...(ctx && ctx.length && ctx.length !== "any" ? { length: ctx.length } : {}),
            ...(ctx && Array.isArray(ctx.languages) && ctx.languages.length ? { languages: [...ctx.languages] } : {}),
          };
        }
        const res = await veraSearch.browse(raw, page);
        if (res && res.needsTmdb) return { items: [], total: 0, hasMore: false, needsTmdb: true, error: NEEDS_TMDB_MSG };
        if (res && res.failed) return { items: [], total: 0, hasMore: false, error: String(res.failed) };
        if (res && Array.isArray(res.items)) {
          const items = res.items.map(normalizeItem).filter(Boolean);
          const total = res.total != null && Number.isFinite(Number(res.total)) ? Number(res.total) : items.length;
          return { items, total, hasMore: !!res.more, recipeSig: typeof res.recipeSig === "string" ? res.recipeSig : "" };
        }
        if (scoped || catalog) return { items: [], total: 0, hasMore: false };
      }

      if (scoped || catalog) return { items: [], total: 0, hasMore: false };

      try {
        const c = typeof core === "function" ? core() : null;
        const dsc = c && c.getState ? await c.getState("discover") : null;
        const metas = dsc && dsc.catalog && dsc.catalog.content && Array.isArray(dsc.catalog.content.content)
          ? (veraAdultTitleMarked(dsc.catalog.addon?.manifest) ? dsc.catalog.content.content.map((m) => ({ ...m, adult: true })) : dsc.catalog.content.content)
          : [];
        if (metas.length) {
          const filtered = filterLocalItems(metas.map(normalizeItem).filter(Boolean));
          return { items: filtered, total: filtered.length, hasMore: false };
        }
      } catch (_) {}

      if (typeof fetch === "function") {
        const urls = state.tab === 1
          ? ["https://v3-cinemeta.strem.io/catalog/movie/top.json"]
          : state.tab === 2
            ? ["https://v3-cinemeta.strem.io/catalog/series/top.json"]
            : [
              "https://v3-cinemeta.strem.io/catalog/movie/top.json",
              "https://v3-cinemeta.strem.io/catalog/series/top.json",
            ];
        const lists = await Promise.all(urls.map((u) => fetch(u).then((r) => (r.ok ? r.json() : { metas: [] })).then((j) => j.metas || []).catch(() => [])));
        const merged = [];
        const seen = new Set();
        const max = Math.max(...lists.map((l) => l.length), 0);
        for (let i = 0; i < max && merged.length < 60; i++) {
          for (const l of lists) {
            const m = l[i];
            if (m && m.id && !seen.has(m.id)) {
              seen.add(m.id);
              merged.push(normalizeItem(m));
            }
          }
        }
        const filtered = filterLocalItems(merged.filter(Boolean));
        return { items: filtered, total: filtered.length, hasMore: false };
      }

      return { items: [], total: 0, hasMore: false };
    }

    function normalizeOpenSpec(rawSpec) {
      if (!rawSpec || typeof rawSpec !== "object") return null;
      const parsed = parseDiscoverHref(rawSpec.href || "");
      const srcFilters = (rawSpec.filters && typeof rawSpec.filters === "object") ? rawSpec.filters : {};
      const mObj = (rawSpec.mood && typeof rawSpec.mood === "object") ? rawSpec.mood : null;
      const isMood = rawSpec.kind === "mood" || rawSpec.from === "Mood" || !!mObj;

      let topGenres = rawSpec.genres || srcFilters.genres || (mObj && mObj.genres) || (parsed.genre ? { [parsed.genre]: 1 } : {});
      let topRating = srcFilters.rating ?? rawSpec.rating ?? (mObj && mObj.rating) ?? 0;
      let topFrom = srcFilters.from ?? (typeof rawSpec.from === "number" ? rawSpec.from : 0);
      let topTo = srcFilters.to ?? (typeof rawSpec.to === "number" ? rawSpec.to : 9999);
      let topDecades = srcFilters.decades || rawSpec.decades || (mObj && Array.isArray(mObj.decades) ? mObj.decades : []) || [];
      const topHideWatched = srcFilters.hideWatched ?? rawSpec.hideWatched ?? isMood;
      let anyGenres = rawSpec.anyGenres || srcFilters.anyGenres || (mObj && mObj.anyGenres) || null;
      let keywords = rawSpec.keywords || srcFilters.keywords || (mObj && mObj.keywords) || null;
      let languages = rawSpec.languages || srcFilters.languages || (mObj && mObj.languages) || null;

      const companyId = extractId(rawSpec.company) ?? ((rawSpec.kind === "company" || rawSpec.kind === "studio") ? extractId(rawSpec.id) : null);
      const networkId = extractId(rawSpec.network) ?? (rawSpec.kind === "network" ? extractId(rawSpec.id) : null);
      let person = null;
      if (rawSpec.person && typeof rawSpec.person === "object") {
        const pid = extractId(rawSpec.person.id);
        const pname = String(rawSpec.person.name || rawSpec.name || "").trim();
        if (pid || pname) person = { ...(pid ? { id: pid } : {}), ...(pname ? { name: pname } : {}) };
      } else if (extractId(rawSpec.person)) {
        person = { id: extractId(rawSpec.person), name: String(rawSpec.name || "").trim() };
      } else if (typeof rawSpec.person === "string" && rawSpec.person.trim()) {
        person = { name: rawSpec.person.trim() };
      } else if (rawSpec.kind === "person") {
        const pid = extractId(rawSpec.id);
        const pname = String(rawSpec.name || "").trim();
        if (pid || pname) person = { ...(pid ? { id: pid } : {}), ...(pname ? { name: pname } : {}) };
      }

      const catalog = rawSpec.catalog || parsed.catalog || null;
      const lookupMoodId = isMood ? (rawSpec.id || (mObj && mObj.id) || "") : "";
      const canonicalMood = (isMood && lookupMoodId && typeof veraMood !== "undefined" && veraMood && typeof veraMood.moodById === "function")
        ? veraMood.moodById(lookupMoodId, undefined, isKidsViewer())
        : null;
      let typeStr = rawSpec.type
        || (rawSpec.tab === 1 ? "movie" : rawSpec.tab === 2 ? "series" : rawSpec.tab === 0 ? "all" : null)
        || (canonicalMood && canonicalMood.type)
        || (mObj && mObj.type)
        || parsed.type
        || null;
      let sort = rawSpec.sort || parsed.sort || "popular";
      const name = String((canonicalMood && canonicalMood.name) || rawSpec.name || rawSpec.title || rawSpec.label || (mObj && mObj.name) || "Browse");
      const color = (canonicalMood && canonicalMood.light) || rawSpec.color || rawSpec.light || (mObj && (mObj.light || mObj.color)) || "#e50914";
      const lineText = (canonicalMood && canonicalMood.line) || rawSpec.line || (mObj && mObj.line) || "";

      let moodMeta = null;
      let moodSource = null;
      let moodTypes = null;
      if (isMood) {
        moodSource = {
          ...(canonicalMood || {}),
          ...(mObj || {}),
          ...(canonicalMood && Array.isArray(canonicalMood.lenses) ? { lenses: canonicalMood.lenses } : {}),
          id: lookupMoodId,
          name: (canonicalMood && canonicalMood.name) || name,
          line: (canonicalMood && canonicalMood.line) || lineText || name,
          light: (canonicalMood && canonicalMood.light) || color,
          custom: !!(rawSpec.custom || (mObj && mObj.custom) || (canonicalMood && canonicalMood.custom)),
          genres: Object.keys(topGenres || {}).length ? topGenres : ((canonicalMood && canonicalMood.genres) || {}),
          rating: Math.max(Number(topRating) || 0, Number(canonicalMood && canonicalMood.rating) || 0),
          ...(typeStr ? { type: typeStr } : {}),
          ...(anyGenres ? { anyGenres: [...anyGenres] } : {}),
          ...(keywords ? { keywords: [...keywords] } : {}),
          ...(languages ? { languages: [...languages] } : {}),
          ...(topDecades.length ? { decades: [...topDecades] } : {}),
        };
        if (typeof veraSearch !== "undefined" && veraSearch && typeof veraSearch.moodToFilter === "function") {
          const overrideType = typeStr || (rawSpec.tab === 1 ? "movie" : rawSpec.tab === 2 ? "series" : rawSpec.tab === 0 ? "all" : null);
          const mf = veraSearch.moodToFilter(moodSource, overrideType, sort, !!(rawSpec.rankForYou || (mObj && mObj.rankForYou)), isKidsViewer());
          if (mf) {
            if (mf.type) typeStr = mf.type;
            if (mf.sort) sort = mf.sort;
            if (mf.base) {
              if (mf.base.genres) topGenres = mf.base.genres;
              if (mf.base.rating !== undefined) topRating = mf.base.rating;
              if (Array.isArray(mf.base.anyGenres)) anyGenres = mf.base.anyGenres;
              if (Array.isArray(mf.base.keywords)) keywords = mf.base.keywords;
              if (Array.isArray(mf.base.languages)) languages = mf.base.languages;
              if (Array.isArray(mf.base.decades)) topDecades = mf.base.decades;
              if (mf.base.mood) moodMeta = mf.base.mood;
            }
          }
        }
        if (!moodMeta) {
          moodMeta = {
            id: moodSource.id,
            name: moodSource.name,
            line: moodSource.line,
            light: moodSource.light,
            custom: moodSource.custom,
            ...(rawSpec.rankForYou || (mObj && mObj.rankForYou) ? { rankForYou: true } : {}),
          };
        }
        const typeIds = typeof veraMood !== "undefined" && typeof veraMood?.moodTypes === "function"
          ? veraMood.moodTypes(moodSource, isKidsViewer())
          : moodSource.supportsMovies === false ? ["series"] : moodSource.supportsSeries === false ? ["movie"] : TYPE_IDS;
        moodTypes = typeIds.map((type) => TYPE_IDS.indexOf(type));
        if (typeIds.length === 1) typeStr = typeIds[0];
      }

      if (!topFrom && (!topTo || topTo >= 9999) && Array.isArray(topDecades) && topDecades.length) {
        const decs = topDecades.map(Number).filter(Number.isFinite).sort((a, b) => a - b);
        if (decs.length) {
          topFrom = decs[0];
          topTo = decs[decs.length - 1] + 9;
        }
      }

      const tab = typeStr === "movie" ? 1
        : typeStr === "series" ? 2
        : typeStr === "all" ? 0
        : Number.isInteger(rawSpec.tab) ? Math.max(0, Math.min(2, rawSpec.tab))
        : (networkId && !companyId) ? 2
        : 0;
      const defaultLine = catalog ? "Catalog from your addons"
        : networkId ? `Series on ${name}`
        : companyId ? `Titles from ${name}`
        : person ? `Filmography for ${person.name || name}`
        : "Popular on your addons, films and series";

      return {
        ...rawSpec,
        name,
        color,
        line: lineText || defaultLine,
        tab,
        sort,
        catalog,
        company: companyId,
        network: networkId,
        person,
        mood: moodMeta,
        moodSource,
        moodTypes,
        filters: cloneFilters({ genres: topGenres, from: topFrom, to: topTo, decades: topDecades, rating: topRating, hideWatched: topHideWatched }),
        anyGenres: Array.isArray(anyGenres) && anyGenres.length ? [...anyGenres] : null,
        keywords: Array.isArray(keywords) && keywords.length ? [...keywords] : null,
        recentDays: rawSpec.recentDays ?? srcFilters.recentDays ?? null,
        maxVotes: rawSpec.maxVotes ?? srcFilters.maxVotes ?? null,
        length: rawSpec.length || srcFilters.length || "any",
        languages: Array.isArray(languages) && languages.length ? [...languages] : null,
      };
    }

    return {
      availableTabs,
      parseDiscoverHref,
      yearsLabel,
      sortLabel,
      countLabel,
      buildChips,
      removeChip,
      resetToBase,
      clearAllFilters,
      filterLocalItems,
      toSearchGenres,
      fetchPage,
      normalizeOpenSpec,
    };
  };
})();
}
