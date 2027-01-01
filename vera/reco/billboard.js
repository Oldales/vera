// Vera: the Home billboard's pool (REV 82): stream-ready recent titles, cached "New for you" candidates and titles
// close to the viewer's taste, curated by the AI (vera/ai/billboard.js) or by rule. Recent titles come from Vera's
// catalog, which needs no key; TMDB is asked when the catalog has too few (BillboardCatalogSpec.lean). Movies are out
// digitally or well-voted releases 21 days out, to avoid CAM-only opening weekends; series stream day-and-date (0-180
// days, no News/Talk). Seams: search, recs (taste snapshot, viewer taste), tags, ai, genres, catalog, vectors.
import { resolveHost, isAdultMetaRow } from "./host.js";
import { tmdbImageUrl } from "./providers/tmdb-img.js";

export function createBillboardPool(deps = {}) {
  const host = resolveHost(deps.host);
  // The viewer's 18+ opt-in (host.viewer.allowAdult already says no for kids profiles and age caps).
  const adultOk = () => !host.viewer.isKids() && !(host.viewer.kidsAge() > 0)
    && typeof host.viewer.allowAdult === "function" && host.viewer.allowAdult() === true;
  const veraSearch = deps.search;
  const veraRecs = deps.recs;
  const veraTags = deps.tags;
  const veraAi = deps.ai;
  const veraGenres = deps.genres;
  const veraTaste = deps.taste;
  const veraSignals = deps.signals;
  const veraCatalog = deps.catalog;
  const veraVectors = deps.vectors;
  const CATALOG_ENOUGH = 6;
  // The id list is a big file (340 KB) asked for while the app starts. Home shows its plain billboard meanwhile and waits
  // 11 seconds for this one (hero.load), so both waits have to fit in that.
  const ID_LIST_MS = 6000, MATCHES_MS = 3200;
  const CINEMA_DAYS = 21;
  const MATCH_YEARS = 10; // (the billboard leans recent: an older match stays For You's)
  const daysSince = (date, now) => (/^\d{4}-\d{2}-\d{2}/.test(date || "") ? Math.floor((now - Date.parse(date.slice(0, 10))) / 86400000) : -1);
  // (1:1 with BillboardCatalogSpec.lean: filmReady, mix, tasteRoom)
  const filmReady = (t, now) => {
    const votes = Number(t.vote_count) || 0;
    return (daysSince(t._digitalDate, now) >= 0 && votes >= 40) || (daysSince(t.release_date, now) >= CINEMA_DAYS && votes >= 150);
  };
  const seriesReady = (t) => Number(t.vote_count) >= 50 || Number(t._catalogVoteCount) >= 1000;
  const mixSeries = (live, anime, every) => {
    if (!live.length) return anime;
    const out = [];
    let i = 0;
    for (const x of anime) {
      if (live.length - i < every) break;
      out.push(...live.slice(i, i + every), x);
      i += every;
    }
    return [...out, ...live.slice(i)];
  };
  const tasteRoom = (profile, found) => Math.min(found, Math.max(2, Math.min(6, 14 - profile)));
  // The lists by turns, each title once
  const byTurns = (lists) => {
    const out = [], seen = new Set();
    const longest = Math.max(0, ...lists.map((l) => (l || []).length));
    for (let i = 0; i < longest; i++) {
      for (const list of lists) {
        const r = list && list[i];
        if (!r || !r.name || seen.has(r.id)) continue;
        seen.add(r.id);
        out.push(r);
      }
    }
    return out;
  };
  const catalogRow = (t) => ({
    id: t.id,
    imdbId: t._imdbId || null,
    name: t.title || t.name || "",
    date: t.release_date || t.first_air_date || "",
    genre_ids: (t.genre_ids || []).slice(0, 4),
    lang: t.original_language || "",
    voteAverage: Number(t.vote_average) || 0,
    voteCount: Number(t.vote_count) || 0,
    popularity: Number(t.popularity) || 0,
    overview: String(t.overview || "").replace(/\s+/g, " ").trim().slice(0, 220),
    posterPath: t.poster_path || "",
    backdropPath: t.backdrop_path || "",
    ...(isAdultMetaRow(t) ? { adult: true } : {}),
  });
  return {
    /** Whether this viewer gets a billboard of their own: with a TMDB key, or with Vera's catalog. Never a kids profile. */
    canCurate() {
      return !host.viewer.isKids() && !(host.viewer.kidsAge() > 0)
        && (!!host.apiKey("tmdbKey") || !!(veraCatalog && veraCatalog.reachable()));
    },

    // Recent films and series from the catalog, ready to stream, best known first.
    async catalogRecent({ wantMovie, wantSeries, adultOn, now, onAdult = () => {} }) {
      if (!veraCatalog || !veraCatalog.reachable()) return { films: [], live: [], anime: [] };
      const ask = (list) => veraCatalog.fetchRecent(list, { includeAdult: adultOn }).catch(() => []);
      const [films, live, anime] = await Promise.all([
        wantMovie ? ask("films") : [], wantSeries ? ask("series") : [], wantSeries ? ask("anime") : [],
      ]);
      for (const t of films) if (isAdultMetaRow(t)) onAdult("movie", catalogRow(t));
      for (const t of [...live, ...anime]) if (isAdultMetaRow(t)) onAdult("series", catalogRow(t));
      const rows = (list, ready) => list.filter((t) => t.backdrop_path && (!isAdultMetaRow(t) || adultOn) && ready(t, now)).map(catalogRow);
      return { films: rows(films, filmReady), live: rows(live, seriesReady), anime: rows(anime, seriesReady) };
    },

    // The catalog's titles closest to what this viewer watches, per kind, best first. Sends catalog ids only, under
    // "Match my taste" (maySendForYou in CatalogVectorSpec.lean), never for a kids profile.
    async tasteMatches(taste, { wantMovie, wantSeries, adultOn, now, onAdult = () => {} }) {
      const out = { movie: [], series: [] };
      const seedsOf = (type) => ((taste && taste.seeds && taste.seeds[type]) || []).slice(0, veraVectors ? veraVectors.FORYOU_MAX_SEEDS : 0);
      const types = [wantMovie && "movie", wantSeries && "series"].filter((t) => t && seedsOf(t).length);
      const who = () => { const v = host.viewer.current(); return v ? `${v.id}:${v.stremioId || ""}` : ""; };
      const asker = who();
      const maySend = () => who() === asker && adultOk() === adultOn && veraVectors.maySendForYou({
        switchOn: host.settings().veraVectorForYou === true,
        kids: host.viewer.isKids() || host.viewer.kidsAge() > 0,
        hasSeeds: types.length > 0,
      });
      if (!veraCatalog || !veraVectors || !maySend()) return out;
      const today = new Date(now).toISOString().slice(0, 10);
      const oldest = new Date(now - MATCH_YEARS * 365 * 86400000).toISOString().slice(0, 10);
      const resolve = async (type, list) => {
        // (the id list is for the default audience only: CatalogStaticSpec.lean staticIdMapAllowed)
        const ids = await Promise.all(list.map((s) => s.tmdbId
          || (adultOn ? 0 : veraCatalog.resolveStaticTmdbId(type === "movie" ? "movie" : "tv", s.imdbId, { timeoutMs: ID_LIST_MS }).catch(() => 0))));
        return list.map((s, i) => ({ ...s, tmdbId: ids[i] })).filter((s) => s.tmdbId > 0);
      };
      await Promise.all(types.map(async (type) => {
        const media = type === "movie" ? "movie" : "tv";
        const [seeds, negs] = await Promise.all([
          resolve(type, seedsOf(type)),
          resolve(type, ((taste.negSeeds && taste.negSeeds[type]) || []).slice(0, veraVectors.FORYOU_MAX_NEG)),
        ]);
        // (the switch or the viewer may have changed while the ids were looked up)
        if (!seeds.length || !maySend()) return;
        const top = Math.max(...seeds.map((s) => s.w));
        const hits = await veraCatalog.fetchForYouVectors({
          media,
          seeds: seeds.map((s) => ({ tmdbId: s.tmdbId, w: Math.max(1, Math.round((s.w / top) * 1000)) })),
          negIds: negs.map((n) => n.tmdbId),
          limit: 40,
          timeoutMs: MATCHES_MS,
          includeAdult: adultOn,
        }).catch(() => []);
        for (const t of hits) if (isAdultMetaRow(t)) onAdult(type, catalogRow(t));
        const excludeIds = taste.excludeImdbIds || new Set(), excludeTmdb = taste.excludeTmdbKeys || new Set();
        out[type] = hits.filter((t) => t._imdbId && t.poster_path && (!isAdultMetaRow(t) || adultOn)
          && (t.release_date || t.first_air_date || "") >= oldest && (t.release_date || t.first_air_date) <= today && t.vote_average >= 6.5 && t.vote_count >= 100
          && (type === "series" || filmReady(t, now))
          && !excludeIds.has(t._imdbId) && !excludeTmdb.has(`${media}/${t.id}`)).map(catalogRow);
      }));
      return out;
    },

    // Stream-ready recent + cached "New for you" + taste candidates for Smarter Billboard Curation (REV 82).
    // Movies use Digital/Physical releases (with_release_type 4|5) + well-voted >=21d releases to avoid
    // CAM-only opening weekends; series stream day-and-date (0-180d, excluding News/Talk).
    billboardCurating: new Map(),
    async recentBillboardCandidates({ source = "mixed", viewerId = null, stremioId = undefined, taste = null, now = Date.now() } = {}) {
      const hasKey = !!host.apiKey("tmdbKey");
      if (source === "rated" || !this.canCurate()) return [];
      const DAY = 86400000;
      const today = new Date(now).toISOString().slice(0, 10);
      const since180 = new Date(now - 180 * DAY).toISOString().slice(0, 10);
      const since365 = new Date(now - 365 * DAY).toISOString().slice(0, 10);
      const since21 = new Date(now - 21 * DAY).toISOString().slice(0, 10);
      // Capture viewer/stremioId & cached New for you + For you synchronously before any await
      const curViewer = host.viewer.current();
      const vid = viewerId || (curViewer ? curViewer.id : null);
      const sid = stremioId !== undefined ? (stremioId || null) : ((curViewer && curViewer.stremioId) || null);
      const adultOn = adultOk();
      const freshCands = [];
      const forYouCands = [];
      // (what any list here marks as adult, for curateBillboardPool)
      const adultRows = [];
      const onAdult = (type, r) => { if (!adultOn) adultRows.push({ type, id: r.imdbId || null, tmdbId: r.id, name: r.name, year: String(r.date || "").slice(0, 4) }); };
      const tmdbMem = typeof veraTags !== "undefined" ? veraTags.readTmdbMem() : null;
      const tmdbIdsMap = (tmdbMem && tmdbMem.ids && typeof tmdbMem.ids === "object") ? tmdbMem.ids : {};
      let recMetaMap = null;
      const getRecMetaMap = () => {
        if (recMetaMap) return recMetaMap;
        recMetaMap = new Map();
        const addBucket = (bucket) => {
          if (!bucket || typeof bucket !== "object") return;
          for (const [bk, entry] of Object.entries(bucket)) {
            const parts = bk.split("/");
            const media = (parts[0] === "tv" || parts[0] === "movie") ? parts[0] : (parts[1] === "tv" || parts[1] === "movie") ? parts[1] : null;
            const list = entry && Array.isArray(entry.list) ? entry.list : null;
            if (!media || !list) continue;
            for (const row of list) {
              if (!Array.isArray(row) || !row[0]) continue;
              const rk = `${media}/${row[0]}`;
              if (!recMetaMap.has(rk)) recMetaMap.set(rk, row);
            }
          }
        };
        if (tmdbMem) { addBucket(tmdbMem.recs); addBucket(tmdbMem.disc); }
        return recMetaMap;
      };
      const hydrateFromMem = (type, imdbId) => {
        const media = type === "movie" ? "movie" : "tv";
        const tid = (typeof veraTags.tmdbIdForImdb === "function" ? veraTags.tmdbIdForImdb(type, imdbId) : null)
          || (Array.isArray(tmdbIdsMap[imdbId]) ? Number(tmdbIdsMap[imdbId][0]) || null : null);
        const rec = tid ? getRecMetaMap().get(`${media}/${tid}`) : null;
        if (rec) {
          const dt = String(rec[4] || "");
          return {
            tmdbId: tid,
            genres: (Array.isArray(rec[3]) ? rec[3] : []).map((g) => veraGenres.TMDB_GENRE_NAMES[g]).filter(Boolean).slice(0, 3),
            date: dt,
            year: dt.slice(0, 4),
            voteAverage: Number(rec[6]) || 0,
            voteCount: Number(rec[7]) || 0,
            popularity: Number(rec[8]) || 0,
            lang: rec[9] || "",
            overview: String(rec[10] || "").replace(/\s+/g, " ").trim().slice(0, 220),
            adult: Boolean(rec[5]),
          };
        }
        const hit = tmdbIdsMap[imdbId];
        if (Array.isArray(hit)) {
          return {
            tmdbId: Number(hit[0]) || tid,
            genres: (Array.isArray(hit[1]) ? hit[1] : []).map((g) => veraGenres.TMDB_GENRE_NAMES[g]).filter(Boolean).slice(0, 3),
            date: "", year: "", voteAverage: 0, voteCount: 0, popularity: 0, lang: hit[2] || "", overview: "", adult: false,
          };
        }
        return { tmdbId: tid, genres: [], date: "", year: "", voteAverage: 0, voteCount: 0, popularity: 0, lang: "", overview: "", adult: false };
      };
      try {
        const fy = JSON.parse(host.local.getItem("dxbi.forYou") || "null");
        const fyAgeOk = fy && (!Number.isFinite(Number(fy.t)) || now - Number(fy.t) <= 24 * 3600e3);
        const fyVerOk = fy && (fy.vera === undefined || fy.vera === 8 || fy.vera === 9 || fy.vera === 10 || fy.vera === 11 || fy.vera === 12);
        const fySig = fy ? String(fy.sig || "") : "";
        const fyAdultAllowed = adultOn || !/(?:^|\|)ad(?:\||$)/.test(fySig);
        const fyTasteAllowed = host.settings().veraVectorForYou !== false || !/(?:^|\|)vfy(?:\||$)/.test(fySig);
        if (fy && fyVerOk && fyAgeOk && fyAdultAllowed && fyTasteAllowed && (!vid || fySig.startsWith(vid + "|")) && (fy.profile || null) === sid) {
          for (const f of [...(Array.isArray(fy.fresh) ? fy.fresh : []), ...(Array.isArray(fy.list) ? fy.list : [])]) {
            if (!f || !/^tt\d+$/.test(f._id || "") || (f.type !== "movie" && f.type !== "series")) continue;
            const hm = hydrateFromMem(f.type, f._id);
            if (isAdultMetaRow(f) || hm.adult) onAdult(f.type, { imdbId: f._id, id: hm.tmdbId, name: f.name || "", date: hm.date });
          }
          const seenProfile = new Set();
          const recentDate = new Date(now - 75 * DAY).toISOString().slice(0, 10);
          if (Array.isArray(fy.fresh)) {
            for (const f of fy.fresh) {
              if (freshCands.length >= 6) break;
              if (!f || !/^tt\d+$/.test(f._id || "") || (f.type !== "movie" && f.type !== "series")) continue;
              if ((source === "movie" && f.type !== "movie") || (source === "series" && f.type !== "series")) continue;
              const k = `${f.type}:${f._id}`;
              if (seenProfile.has(k)) continue;
              seenProfile.add(k);
              const hm = hydrateFromMem(f.type, f._id);
              const isAd = isAdultMetaRow(f) || hm.adult;
              if (isAd && !adultOn) continue;
              freshCands.push({
                key: k,
                type: f.type,
                id: f._id,
                tmdbId: hm.tmdbId,
                name: f.name || "",
                date: hm.date || recentDate,
                syntheticDate: !hm.date,
                year: hm.year,
                genres: hm.genres,
                lang: hm.lang,
                voteAverage: hm.voteAverage,
                voteCount: hm.voteCount,
                popularity: hm.popularity,
                overview: hm.overview,
                poster: f.poster || "",
                background: "",
                _stock: true,
                ...(isAd ? { adult: true } : {}),
              });
            }
          }
          // Also blend up to 6 top cached "For you" picks (balanced movies/series) so each profile's billboard
          // has strong profile-specific contenders even before global trending matches its niche
          if (Array.isArray(fy.list)) {
            const fyMovies = fy.list.filter((x) => x && x.type === "movie" && /^tt\d+$/.test(x._id || ""));
            const fySeries = fy.list.filter((x) => x && x.type === "series" && /^tt\d+$/.test(x._id || ""));
            const orderedFy = source === "movie" ? fyMovies : source === "series" ? fySeries : (() => {
              const mix = [];
              const maxL = Math.max(fyMovies.length, fySeries.length);
              for (let i = 0; i < maxL; i++) {
                if (fyMovies[i]) mix.push(fyMovies[i]);
                if (fySeries[i]) mix.push(fySeries[i]);
              }
              return mix;
            })();
            for (const f of orderedFy) {
              if (forYouCands.length >= 6) break;
              const k = `${f.type}:${f._id}`;
              if (seenProfile.has(k)) continue;
              seenProfile.add(k);
              const hm = hydrateFromMem(f.type, f._id);
              const isAd = isAdultMetaRow(f) || hm.adult;
              if (isAd && !adultOn) continue;
              forYouCands.push({
                key: k,
                type: f.type,
                id: f._id,
                tmdbId: hm.tmdbId,
                name: f.name || "",
                date: hm.date,
                syntheticDate: false,
                year: hm.year,
                genres: hm.genres,
                lang: hm.lang,
                voteAverage: hm.voteAverage,
                voteCount: hm.voteCount,
                popularity: hm.popularity,
                overview: hm.overview,
                poster: f.poster || "",
                background: "",
                _stock: true,
                ...(isAd ? { adult: true } : {}),
              });
            }
          }
        }
      } catch (_) { /* ignore */ }
      const cacheTtl = 6 * 3600e3;
      const readPool = () => (typeof veraAi !== "undefined" ? veraAi.readStore("vera.billboardPool", 1) : { v: 1, items: {} });
      const writePool = (st) => { if (typeof veraAi !== "undefined") veraAi.writeStore("vera.billboardPool", st, 18, cacheTtl); };
      const poolStore = readPool();
      const newSlices = Object.create(null);
      const fetchSlice = async (baseKey, path, params) => {
        // (opted-in slices are cached apart from the plain ones)
        const sliceKey = adultOn ? `${baseKey}_a` : baseKey;
        const hit = poolStore.items[sliceKey];
        const kind = path.endsWith("movie") ? "movie" : "series";
        if (hit && Array.isArray(hit.list) && now - Number(hit.at || 0) <= cacheTtl) {
          for (const r of hit.marked || []) onAdult(kind, r);
          return hit.list;
        }
        const j = await veraSearch.get(path, params).catch(() => null);
        const markedRows = adultOn ? [] : ((j && j.results) || []).filter((r) => r && r.id && isAdultMetaRow(r))
          .map((r) => ({ id: r.id, name: r.title || r.name || "", date: r.release_date || r.first_air_date || "" }));
        for (const r of markedRows) onAdult(kind, r);
        const list = ((j && j.results) || []).filter((r) => r && r.id && (!isAdultMetaRow(r) || adultOn) && r.backdrop_path && r.overview).slice(0, 20).map((r) => ({
          id: r.id,
          name: r.title || r.name || "",
          date: r.release_date || r.first_air_date || "",
          genre_ids: (r.genre_ids || []).slice(0, 4),
          lang: r.original_language || "",
          voteAverage: Number(r.vote_average) || 0,
          voteCount: Number(r.vote_count) || 0,
          popularity: Number(r.popularity) || 0,
          overview: String(r.overview || "").replace(/\s+/g, " ").trim().slice(0, 220),
          posterPath: r.poster_path || "",
          backdropPath: r.backdrop_path || "",
          ...(isAdultMetaRow(r) ? { adult: true } : {}),
        }));
        if (list.length) newSlices[sliceKey] = { at: now, list, ...(markedRows.length ? { marked: markedRows } : {}) };
        return list;
      };
      const wantMovie = source === "mixed" || source === "movie";
      const wantSeries = source === "mixed" || source === "series";
      // Profile-genre TMDB recent slices (REV 86): map & validate genre IDs per endpoint (TV->Movie and Movie->TV)
      // before slicing to 2 so single-media IDs (10765/10759 on movie, 27/53/10749 on tv) never yield empty slices.
      const MOVIE_GENRE_IDS = new Set([28, 12, 16, 35, 80, 99, 18, 10751, 14, 36, 27, 10402, 9648, 10749, 878, 10770, 53, 10752, 37]);
      const TV_TO_MOVIE = { 10759: 28, 10765: 878, 10768: 10752, 10762: 10751 };
      const TV_GENRE_IDS = new Set([10759, 16, 35, 80, 99, 18, 10751, 10762, 9648, 10764, 10765, 10766, 10768, 37]);
      const rawTopIds = Array.isArray(taste && taste.topGenreIds) ? taste.topGenreIds : [];
      const movieTasteIds = [...new Set(rawTopIds.map((g) => TV_TO_MOVIE[g] || g).filter((g) => MOVIE_GENRE_IDS.has(g)))].slice(0, 2);
      const tvTasteIds = [...new Set(rawTopIds.map((g) => (veraSearch.TV_GENRE && veraSearch.TV_GENRE[g] !== undefined ? veraSearch.TV_GENRE[g] : g)).filter((g) => TV_GENRE_IDS.has(g)))].slice(0, 2);
      const [found, matches] = await Promise.all([
        this.catalogRecent({ wantMovie, wantSeries, adultOn, now, onAdult }),
        this.tasteMatches(taste, { wantMovie, wantSeries, adultOn, now, onAdult }),
      ]);
      // (someone else on screen by now, or a child: nothing more is asked for the viewer this began for)
      const nowOn = host.viewer.current();
      if ((nowOn ? nowOn.id : null) !== (curViewer ? curViewer.id : null) || ((nowOn && nowOn.stremioId) || null) !== ((curViewer && curViewer.stremioId) || null)
        || adultOk() !== adultOn || !this.canCurate()) return [];
      // A viewer whose genres this device doesn't know (no TMDB key): what the matches mostly are stands in for them
      const matchGenres = { movie: new Map(), series: new Map() };
      if (!rawTopIds.length) {
        for (const type of ["movie", "series"]) {
          const of = matchGenres[type];
          for (const r of matches[type]) for (const g of r.genre_ids) of.set(g, (of.get(g) || 0) + veraTaste.tasteGenreIdf(g, type));
        }
      }
      const topOf = (type) => [...matchGenres[type]].sort((a, b) => b[1] - a[1]).slice(0, 2).map(([g]) => g);
      const filmIds = movieTasteIds.length ? movieTasteIds : topOf("movie"), showIds = tvTasteIds.length ? tvTasteIds : topOf("series");
      // (the viewer's genres by turns with the best known)
      const led = (rows, ids) => byTurns([rows.filter((r) => r.genre_ids.some((g) => ids.includes(g))), rows]);
      const fromCatalog = {
        films: led(found.films, filmIds),
        shows: mixSeries(led(found.live, showIds), led(found.anime, showIds), showIds.includes(16) ? 1 : 3),
      };
      const isSeen = (r, media) => !!(taste && ((taste.excludeImdbIds && taste.excludeImdbIds.has(r.imdbId))
        || (taste.excludeTmdbKeys && taste.excludeTmdbKeys.has(`${media}/${r.id}`))));
      const unseen = (rows, media) => rows.filter((r) => !isSeen(r, media));
      const unseenFirst = (rows, media) => [...unseen(rows, media), ...rows.filter((r) => isSeen(r, media))];
      const unseenFilms = unseen(fromCatalog.films, "movie"), unseenShows = unseen(fromCatalog.shows, "tv");
      if (unseenFilms.length >= CATALOG_ENOUGH) fromCatalog.films = unseenFilms;
      if (unseenShows.length >= CATALOG_ENOUGH) fromCatalog.shows = unseenShows;
      const recentAnime = new Set(found.anime.map((r) => r.id));
      const askMovies = wantMovie && hasKey && unseenFilms.length < CATALOG_ENOUGH;
      const askSeries = wantSeries && hasKey && unseenShows.length < CATALOG_ENOUGH;
      const tasks = [];
      let movieTasteTaskIdx = -1, tvTasteTaskIdx = -1;
      if (askMovies) {
        tasks.push(fetchSlice(`m_dig_${today}`, "discover/movie", {
          with_release_type: "4|5",
          "release_date.gte": since180,
          "release_date.lte": today,
          "primary_release_date.gte": since180,
          "primary_release_date.lte": today,
          sort_by: "popularity.desc",
          "vote_count.gte": 40,
          "vote_average.gte": 6.2,
          include_adult: adultOn,
          page: 1,
        }));
        tasks.push(fetchSlice(`m_vot_${today}`, "discover/movie", {
          "primary_release_date.gte": since180,
          "primary_release_date.lte": since21,
          sort_by: "popularity.desc",
          "vote_count.gte": 150,
          "vote_average.gte": 6.3,
          include_adult: adultOn,
          page: 1,
        }));
        if (movieTasteIds.length) {
          movieTasteTaskIdx = tasks.length;
          const gk = [...movieTasteIds].sort((a, b) => a - b).join("_");
          tasks.push(fetchSlice(`m_pg_${gk}_${today}`, "discover/movie", {
            with_genres: movieTasteIds.join("|"),
            "primary_release_date.gte": since365,
            "primary_release_date.lte": since21,
            sort_by: "popularity.desc",
            "vote_count.gte": 30,
            "vote_average.gte": 6.4,
            include_adult: adultOn,
            page: 1,
          }));
        }
      }
      if (askSeries) {
        tasks.push(fetchSlice(`tv_rec_${today}`, "discover/tv", {
          "first_air_date.gte": since180,
          "first_air_date.lte": today,
          sort_by: "popularity.desc",
          "vote_count.gte": 50,
          "vote_average.gte": 6.8,
          without_genres: "10763,10767",
          include_adult: adultOn,
          page: 1,
        }));
        if (tvTasteIds.length) {
          tvTasteTaskIdx = tasks.length;
          const gk = [...tvTasteIds].sort((a, b) => a - b).join("_");
          tasks.push(fetchSlice(`tv_pg_${gk}_${today}`, "discover/tv", {
            with_genres: tvTasteIds.join("|"),
            "first_air_date.gte": since365,
            "first_air_date.lte": today,
            sort_by: "popularity.desc",
            "vote_count.gte": 25,
            "vote_average.gte": 6.8,
            without_genres: "10763,10767",
            include_adult: adultOn,
            page: 1,
          }));
        }
      }
      let res;
      try {
        res = await Promise.all(tasks);
      } finally {
        const keys = Object.keys(newSlices);
        if (keys.length) {
          const latest = readPool();
          for (const k of keys) latest.items[k] = newSlices[k];
          writePool(latest);
        }
      }
      const searchImdb = host.storage.get("searchImdb", null) || {};
      const toCand = (type, r) => {
        const media = type === "movie" ? "movie" : "tv";
        const imdb = r.imdbId || veraSearch.readForYouImdb(media, r.id) || (searchImdb[`${media}:${r.id}`] && /^tt\d+$/.test(searchImdb[`${media}:${r.id}`]) ? searchImdb[`${media}:${r.id}`] : null);
        return {
          key: imdb ? `${type}:${imdb}` : `${type}:tmdb:${r.id}`,
          type,
          id: imdb || null,
          tmdbId: r.id,
          name: r.name,
          date: r.date,
          year: String(r.date || "").slice(0, 4),
          genres: (r.genre_ids || []).map((g) => veraGenres.TMDB_GENRE_NAMES[g]).filter(Boolean).slice(0, 3),
          lang: r.lang || "",
          voteAverage: r.voteAverage,
          voteCount: r.voteCount,
          popularity: r.popularity,
          overview: r.overview,
          poster: tmdbImageUrl(r.posterPath, "w500", { empty: "" }),
          background: tmdbImageUrl(r.backdropPath, "w1280", { empty: "" }),
          _stock: true,
          ...(r.adult ? { adult: true } : {}),
        };
      };
      let movieRows = fromCatalog.films, seriesRows = fromCatalog.shows;
      let idx = 0;
      if (askMovies) {
        const globalM = [res[idx++], res[idx++]];
        const tasteM = movieTasteTaskIdx >= 0 ? res[idx++] : [];
        // Interleave profile-genre hits ahead of generic global hits so niche profiles see their taste represented
        const slicesM = tasteM && tasteM.length ? [tasteM, ...globalM] : globalM;
        movieRows = byTurns([movieRows, ...slicesM]);
      }
      if (askSeries) {
        const globalS = res[idx++] || [];
        const tasteS = tvTasteTaskIdx >= 0 ? res[idx++] : [];
        const slicesS = tasteS && tasteS.length ? [tasteS, globalS] : [globalS];
        seriesRows = byTurns([seriesRows, ...slicesS]);
      }
      const moviesLeft = unseen(movieRows, "movie"), seriesLeft = unseen(seriesRows, "tv");
      const enoughLeft = moviesLeft.length + seriesLeft.length >= CATALOG_ENOUGH;
      movieRows = enoughLeft ? moviesLeft : unseenFirst(movieRows, "movie");
      seriesRows = enoughLeft ? seriesLeft : unseenFirst(seriesRows, "tv");
      const movies = movieRows.map((r) => toCand("movie", r)), series = seriesRows.map((r) => toCand("series", r));
      // Reserve slots inside the 24-item recent cap for cached "New for you" + "For you" profile picks
      const profileCands = [...freshCands, ...forYouCands];
      // (both 0..1, for rankBillboardDeterministic. tasteFit: a match by its place. genreFit: how much of a title is what
      // the matches mostly are, when matchGenres stands in)
      const fitOf = new Map(), genreFitOf = new Map();
      const matchRows = [];
      for (const [type, pool] of [["movie", movies], ["series", series]]) {
        const hits = matches[type];
        hits.forEach((r, rank) => {
          const c = toCand(type, r);
          fitOf.set(c.key, veraVectors.tasteRankScore(rank) / veraVectors.FORYOU_TOWER_CAP);
        });
        const count = matchGenres[type];
        if (!count.size) continue;
        const most = Math.max(...count.values()) || 1;
        const note = (key, gs) => genreFitOf.set(key, gs.length ? gs.reduce((s, g) => s + (count.get(g) || 0), 0) / gs.length / most : 0);
        hits.forEach((r) => note(toCand(type, r).key, r.genre_ids));
        pool.forEach((c, i) => note(c.key, (type === "movie" ? movieRows : seriesRows)[i].genre_ids));
      }
      const firstRecent = (room, skip) => {
        const first = [], take = (c) => { if (c && first.length < room && !skip.has(c.key)) first.push(c); };
        for (let i = 0; i < Math.max(movies.length, series.length) && first.length < room; i++) {
          if (source !== "series") take(movies[i]);
          if (source !== "movie") take(series[i]);
        }
        return first;
      };
      const recentRoom = (matched) => Math.max(0, 24 + Math.min(2, matched) - profileCands.length - matched);
      // (the recent titles that get in whatever the matches are: sureRoom)
      const sure = firstRecent(recentRoom(tasteRoom(profileCands.length, Infinity)), new Set());
      const inRecent = new Set([...sure, ...profileCands].map((c) => c.key));
      for (let i = 0; i < Math.max(matches.movie.length, matches.series.length); i++) {
        for (const type of ["movie", "series"]) {
          const c = matches[type][i] && toCand(type, matches[type][i]);
          if (c && !inRecent.has(c.key)) matchRows.push(c);
        }
      }
      const tasteCands = matchRows.slice(0, tasteRoom(profileCands.length, matchRows.length));
      const tmdbOut = firstRecent(recentRoom(tasteCands.length), new Set(tasteCands.map((c) => c.key)));
      const haveImdb = new Set(tmdbOut.map((c) => c.id && `${c.type}:${c.id}`).filter(Boolean));
      const out = [...tmdbOut];
      for (const f of [...profileCands, ...tasteCands]) {
        if (haveImdb.has(f.key)) continue;
        haveImdb.add(f.key);
        out.push(f);
      }
      for (const c of out) {
        if (fitOf.has(c.key)) c.tasteFit = fitOf.get(c.key);
        if (genreFitOf.has(c.key)) c.genreFit = genreFitOf.get(c.key);
        // (an anime from the recent list, for a viewer who doesn't watch any: the ranking keeps them few)
        if (c.type === "series" && !c.tasteFit && !showIds.includes(16) && recentAnime.has(c.tmdbId)) c.fewAnime = true;
      }
      // (what these lists mark as adult: curateBillboardPool keeps it out of the addons' lists too)
      if (adultRows.length) out.adultRows = adultRows;
      return out;
    },
    // RecSys v3: deterministic personalized Billboard curation (runs with zero OpenRouter key so every viewer
    // gets watched/hidden/dismissed-free, multi-interest, fresh, balanced hero picks with minimal For-You overlap)
    rankBillboardDeterministic(pool, taste, { source = "mixed", limit = 10, claimedForYou = null, signals = null, now = Date.now() } = {}) {
      if (!Array.isArray(pool) || pool.length <= 1) return pool || [];
      const clusters = (taste && Array.isArray(taste.clusters)) ? taste.clusters : [];
      const topGenreIds = (taste && Array.isArray(taste.topGenreIds)) ? taste.topGenreIds : [];
      const multiLangs = (taste && Array.isArray(taste.multiLangs)) ? taste.multiLangs : [];
      const langShareMap = new Map(multiLangs.map((x) => [x.lang, x.share]));
      const genreIdByName = new Map(Object.entries(veraGenres.TMDB_GENRE_NAMES).map(([id, nm]) => [String(nm).toLowerCase(), Number(id)]));
      const toGenreIds = (gs) => (Array.isArray(gs) ? gs : []).map((g) => (typeof g === "number" ? g : (genreIdByName.get(String(g || "").toLowerCase()) || 0))).filter((n) => n > 0);
      const DAY = 86400000;
      const scored = pool.map((c, idx) => {
        const gIds = toGenreIds(c.genres);
        const tuple = [c.tmdbId || 0, c.name || "", "", gIds, c.date || c.year || "", 0, Number(c.voteAverage) || 0, Number(c.voteCount) || 0, Number(c.popularity) || 0, c.lang || ""];
        const q = veraTaste && typeof veraTaste.tasteQualityScore === "function" ? veraTaste.tasteQualityScore(tuple, 120) : 1;
        let fit = 1;
        if (veraTaste && typeof veraTaste.tasteMultiInterestFit === "function" && (clusters.length || topGenreIds.length)) {
          const fakeScores = new Map(topGenreIds.map((g, i) => [g, Math.max(0.1, 0.5 - i * 0.08)]));
          const mf = veraTaste.tasteMultiInterestFit(tuple, { clusters, genreScores: fakeScores, total: 1, type: c.type === "movie" ? "movie" : "series" });
          fit = 0.55 + Math.min(1.6, mf.score * 3.5);
        } else if (Number.isFinite(c.genreFit)) {
          fit = 0.55 + 1.05 * c.genreFit;
        }
        const lBoost = c.lang && langShareMap.has(c.lang) ? 1 + 0.4 * langShareMap.get(c.lang) : 1;
        let recBoost = 1;
        if (source !== "rated" && c.date && /^\d{4}-\d{2}-\d{2}/.test(c.date)) {
          const ageDays = Math.max(0, (now - Date.parse(c.date)) / DAY);
          if (ageDays <= 90) recBoost = 1.24;
          else if (ageDays <= 180) recBoost = 1.14;
          else if (ageDays <= 365) recBoost = 1.06;
        }
        let sigMult = 1;
        if (signals && c.id && signals[c.id] && veraTaste && typeof veraTaste.tasteSignalAdjAt === "function") {
          sigMult = 1 + Math.max(-0.5, veraTaste.tasteSignalAdjAt(signals[c.id], now));
        }
        // Softly demote titles already featured in For you / New for you so Billboard & Home rows stay distinct
        const dupMult = claimedForYou && c.id && claimedForYou.has(c.id) ? 0.68 : 1;
        const tasteMult = 1 + 0.4 * (Number(c.tasteFit) || 0);
        return { c, idx, rel: q * fit * lBoost * recBoost * sigMult * dupMult * tasteMult, gIds, stem: veraTaste ? veraTaste.tasteStem(c.name) : null };
      });
      // Greedy balanced selection: franchise spacing + movie/series mix (max 4 of one kind in top 6) + genre diversity
      const remaining = scored.slice();
      const out = [];
      const stemCounts = new Map();
      const typeCounts = { movie: 0, series: 0 };
      // (animeNext in BillboardCatalogSpec.lean: one after every three other series, while there is anything else)
      let animeOut = 0;
      const animeWaits = (x) => x.c.fewAnime && (animeOut + 1) * 3 > typeCounts.series - animeOut;
      const jaccard = (a, b) => {
        if (!a.length || !b.length) return 0;
        let inter = 0;
        for (const g of a) if (b.includes(g)) inter++;
        return inter / (a.length + b.length - inter);
      };
      const maxRel = Math.max(...remaining.map((x) => x.rel), 1e-6);
      while (remaining.length && out.length < limit) {
        let bestI = 0, bestS = -Infinity;
        const recent = out.slice(-3);
        const needOtherType = source === "mixed" && out.length < 6 && (typeCounts.movie >= 4 || typeCounts.series >= 4);
        const crowdedType = typeCounts.movie >= 4 ? "movie" : "series";
        const hasAlt = needOtherType && remaining.some((x) => x.c.type !== crowdedType && !animeWaits(x));
        const hasOther = remaining.some((x) => !animeWaits(x));
        for (let i = 0; i < remaining.length; i++) {
          const x = remaining[i];
          if (hasAlt && x.c.type === crowdedType) continue;
          if (hasOther && animeWaits(x)) continue;
          let s = x.rel / maxRel;
          if (x.stem && stemCounts.get(x.stem)) s -= 0.35 * stemCounts.get(x.stem);
          if (recent.length) {
            let maxSim = 0;
            for (const p of recent) {
              const sim = jaccard(x.gIds, p.gIds);
              if (sim > maxSim) maxSim = sim;
            }
            s -= 0.12 * maxSim;
          }
          if (s > bestS) { bestS = s; bestI = i; }
        }
        const [chosen] = remaining.splice(bestI, 1);
        out.push(chosen);
        if (chosen.stem) stemCounts.set(chosen.stem, (stemCounts.get(chosen.stem) || 0) + 1);
        if (chosen.c.type === "movie" || chosen.c.type === "series") typeCounts[chosen.c.type]++;
        if (chosen.c.fewAnime) animeOut++;
      }
      return out.map((x) => x.c);
    },
    async curateBillboardPool(stockCandidates, { source = "mixed", viewerId = null, stremioId = undefined, recentTask = null, aiDeadline = Date.now() + 12000, priority = false } = {}) {
      const aiOn = typeof veraAi !== "undefined" && typeof veraAi.billboardAiEnabled === "function" && veraAi.billboardAiEnabled();
      if (!aiOn && !this.canCurate()) return null;
      // Never build & cache a 6-hour billboard while a Stremio Premium profile's library is still arriving
      if (typeof veraSearch.libraryState === "function" && (veraSearch.libraryState() === "theirs" || (typeof veraSearch.libraryOnItsWay === "function" && veraSearch.libraryOnItsWay()))) {
        return null;
      }
      const curOwner = host.viewer.current();
      const vid = viewerId || (curOwner ? curOwner.id : null);
      const sid = stremioId !== undefined ? (stremioId || null) : ((curOwner && curOwner.stremioId) || null);
      const allowAdultNow = () => !!(host.viewer.allowAdult && host.viewer.allowAdult());
      const allowAdult = allowAdultNow();
      const cacheKeyFor = () => {
        const ad = allowAdultNow();
        return aiOn && typeof veraAi.billboardCacheKey === "function"
          ? veraAi.billboardCacheKey(vid, source, sid, ad)
          : `${vid || "anon"}:${sid || ""}:${source}:det${ad ? ":ad" : ""}${host.settings().veraVectorForYou === false ? ":nt" : ""}`;
      };
      const runKey = cacheKeyFor();
      if (this.billboardCurating.has(runKey)) return this.billboardCurating.get(runKey);
      let selfTask = null;
      const stillActive = () => {
        if (selfTask && this.billboardCurating.get(runKey) !== selfTask) return false;
        const curAi = typeof veraAi !== "undefined" && typeof veraAi.billboardAiEnabled === "function" && veraAi.billboardAiEnabled();
        if (curAi !== aiOn || cacheKeyFor() !== runKey) return false;
        if (host.viewer.isKids()) return false;
        const cur = host.viewer.current();
        if (cur) {
          if (vid && cur.id !== vid) return false;
          if ((cur.stremioId || null) !== sid) return false;
        }
        return true;
      };
      if (!stillActive()) return null;
      // Capture taste synchronously before any await so a mid-flight profile switch can never mix profiles
      const taste = veraRecs.tasteSnapshot(vid);
      const viewerSignals = veraSignals && typeof veraSignals.forYouSignalsFor === "function"
        ? veraSignals.forYouSignalsFor(vid, sid)
        : {};
      const cachedFy = typeof veraRecs.cachedForYouIds === "function" ? veraRecs.cachedForYouIds(vid, sid) : null;
      const task = (async () => {
        const recent = await Promise.resolve(recentTask || this.recentBillboardCandidates({ source, viewerId: vid, stremioId: sid, taste })).catch(() => []);
        if (!stillActive()) return null;
        const normTitle = (type, name, year) => `${type}|${String(name || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()}|${String(year || "").slice(0, 4)}`;
        const extractYear = (m) => {
          const s = String(m.releaseInfo || m.year || m.released || "");
          const match = s.match(/\b(19|20)\d{2}\b/);
          return match ? match[0] : "";
        };
        const toStockCand = (m) => {
          const yr = extractYear(m);
          const released = typeof m.released === "string" && /^\d{4}-\d{2}-\d{2}/.test(m.released) ? m.released.slice(0, 10) : yr;
          return {
            key: `${m.type}:${m.id}`,
            type: m.type,
            id: m.id,
            tmdbId: null,
            name: m.name || "",
            date: released,
            year: yr,
            genres: Array.isArray(m.genres) ? m.genres.slice(0, 3) : [],
            lang: "",
            voteAverage: parseFloat(m.imdbRating) || 0,
            voteCount: 0,
            popularity: 0,
            overview: String(m.description || "").replace(/\s+/g, " ").trim().slice(0, 220),
            poster: m.poster || "",
            background: m.background || "",
            raw: m,
          };
        };
        // (a title one source marks as adult stays out whichever source it also comes from)
        const marked = new Set();
        if (!allowAdult) {
          const adults = [...recent, ...(Array.isArray(stockCandidates) ? stockCandidates : [])].filter((c) => c && isAdultMetaRow(c));
          for (const c of [...adults, ...(recent.adultRows || [])]) {
            if (c.id) marked.add(`${c.type}:${c.id}`);
            if (c.tmdbId) marked.add(`${c.type}:tmdb:${c.tmdbId}`);
            const year = c.year || extractYear(c);
            if (c.name && year) marked.add(normTitle(c.type, c.name, year));
          }
        }
        const filterExcl = (list, excludeSet, excludeTmdb) => list.filter((c) => {
          if (!c || !c.name) return false;
          if (!allowAdult && (isAdultMetaRow(c) || (c.raw && isAdultMetaRow(c.raw)))) return false;
          if (marked.size && ((c.id && marked.has(`${c.type}:${c.id}`)) || (c.tmdbId && marked.has(`${c.type}:tmdb:${c.tmdbId}`)) || (c.year && marked.has(normTitle(c.type, c.name, c.year))))) return false;
          if (c.id && excludeSet.has(c.id)) return false;
          if (c.tmdbId && excludeTmdb.has(`${c.type === "movie" ? "movie" : "tv"}/${c.tmdbId}`)) return false;
          return true;
        });
        const stockAll = (Array.isArray(stockCandidates) ? stockCandidates : [])
          .filter((m) => m && typeof m.id === "string" && m.name && (m.type === "movie" || m.type === "series") && (allowAdult || !isAdultMetaRow(m)))
          .map(toStockCand);
        // Merge recent (~65%) + stock (~35%) for mixed/movie/series, or acclaimed stock only for "rated"
        const buildPool = (excludeSet, excludeTmdb) => {
          const recF = source === "rated" ? [] : filterExcl(recent, excludeSet, excludeTmdb).slice(0, 26);
          const stkF = filterExcl(stockAll, excludeSet, excludeTmdb);
          const pool = [];
          const byId = new Map();
          const byTitle = new Map();
          for (const c of recF) {
            pool.push(c);
            if (c.id) byId.set(`${c.type}:${c.id}`, c);
            const tk = normTitle(c.type, c.name, c.year);
            if (c.year) byTitle.set(tk, c);
          }
          const stockCap = source === "rated" ? 36 : 14;
          let addedStock = 0;
          for (const s of stkF) {
            const idK = `${s.type}:${s.id}`;
            const tk = normTitle(s.type, s.name, s.year);
            const existing = byId.get(idK) || (s.year ? byTitle.get(tk) : null);
            if (existing) {
              // Merge Cinemeta/addon IMDb id & any missing metadata (e.g. onto sparse New for you stubs)
              if (!existing.id && s.id) { existing.id = s.id; existing.key = idK; }
              if (!existing.raw && s.raw) existing.raw = s.raw;
              if (!existing.overview && s.overview) existing.overview = s.overview;
              if ((!existing.genres || !existing.genres.length) && s.genres.length) existing.genres = s.genres;
              if (!existing.voteAverage && s.voteAverage) existing.voteAverage = s.voteAverage;
              if (!existing.year && s.year) existing.year = s.year;
              if (existing.syntheticDate && s.date) { existing.date = s.date; existing.syntheticDate = false; }
              if (!existing.background && s.background) existing.background = s.background;
              if (!existing.poster && s.poster) existing.poster = s.poster;
              continue;
            }
            if (addedStock >= stockCap) continue;
            byId.set(idK, s);
            if (s.year) byTitle.set(tk, s);
            pool.push(s);
            addedStock++;
          }
          return pool;
        };
        const neverShow = new Set([...taste.hiddenImdbIds, ...(taste.dismissedImdbIds || [])]);
        let relaxedWatched = false;
        let pool = buildPool(taste.excludeImdbIds, taste.excludeTmdbKeys);
        // Only relax watched exclusion if fewer than 3 candidates remain (hidden & dismissed titles always stay excluded)
        if (pool.length < 3) {
          relaxedWatched = true;
          pool = buildPool(neverShow, taste.hardExcludeTmdbKeys || new Set());
        }
        if (pool.length <= 1) return null;

        let curated;
        if (aiOn) {
          const billboardTagFor = (c) => {
            if (!c) return null;
            const tid = c.tmdbId || (c.id ? veraTags.tmdbIdForImdb(c.type, c.id) : null);
            return tid ? veraTags.tagFor(c.type, tid) : null;
          };
          curated = await veraAi.curateBillboard(pool, taste, {
            source,
            deadline: aiDeadline,
            priority,
            limit: 10,
            signals: viewerSignals,
            claimedForYou: cachedFy ? cachedFy.all : null,
            ...veraRecs.viewerTaste({ tagFor: billboardTagFor }),
          });
        } else {
          const detList = this.rankBillboardDeterministic(pool, taste, {
            source,
            limit: 10,
            claimedForYou: cachedFy ? cachedFy.all : null,
            signals: viewerSignals,
          });
          curated = { list: detList, applied: detList.length > 0 };
        }
        if (!stillActive() || !curated.applied || !Array.isArray(curated.list) || !curated.list.length) return null;
        // Gently warm uncached billboard candidates in the background (never blocks billboard load)
        if (typeof veraTags !== "undefined") {
          const bJobs = [];
          for (const c of curated.list.slice(0, 6)) {
            const tid = c.tmdbId || (c.id ? veraTags.tmdbIdForImdb(c.type, c.id) : null);
            if (!tid) continue;
            const media = c.type === "movie" ? "movie" : "tv";
            const isAnime = c.lang === "ja" && Array.isArray(c.genres) && c.genres.some((g) => /anim/i.test(String(g)));
            bJobs.push({ key: `${media}/${tid}`, type: c.type, tmdbId: tid, imdbId: c.id || null, title: c.name || "", isAnime, full: true });
          }
          if (bJobs.length) veraTags.warm(bJobs, (p, q) => veraSearch.get(p, q));
        }

        // Resolve IMDb ids in parallel ONLY for the top 10 curated picks that don't already have one
        const resolved = await Promise.all(curated.list.map(async (c) => {
          let id = c.id;
          if (!id && c.tmdbId) {
            const media = c.type === "movie" ? "movie" : "tv";
            // (the catalog's id list first, for the default audience: BillboardCatalogSpec.lean idFrom)
            if (!allowAdult && veraCatalog) {
              id = await veraCatalog.resolveStaticImdbId(media, c.tmdbId).catch(() => null);
            }
            if (!id) id = await veraSearch.resolveImdb(media, c.tmdbId).catch(() => null);
          }
          if (!id || neverShow.has(id) || (!relaxedWatched && taste.watchedImdbIds.has(id))) return null;
          const isAd = isAdultMetaRow(c) || (c.raw && isAdultMetaRow(c.raw));
          if ((isAd || marked.has(`${c.type}:${id}`)) && !allowAdult) return null;
          if (c.raw) {
            return {
              id,
              type: c.type,
              name: c.raw.name || c.name,
              description: c.raw.description || c.overview || "",
              background: c.raw.background || c.background || "",
              poster: c.raw.poster || c.poster || "",
              logo: c.raw.logo || undefined,
              releaseInfo: c.raw.releaseInfo || c.year || "",
              genres: Array.isArray(c.raw.genres) && c.raw.genres.length ? c.raw.genres : (Array.isArray(c.genres) ? c.genres : []),
              imdbRating: c.raw.imdbRating || undefined,
              runtime: c.raw.runtime || undefined,
              _stock: c.raw._stock !== false,
              ...(isAd ? { adult: true } : {}),
            };
          }
          return {
            id,
            type: c.type,
            name: c.name,
            description: c.overview || "",
            background: c.background || "",
            poster: c.poster || "",
            releaseInfo: c.year || "",
            genres: Array.isArray(c.genres) ? c.genres : [],
            _stock: true,
            ...(isAd ? { adult: true } : {}),
          };
        }));
        if (!stillActive()) return null;
        const out = [], seen = new Set();
        for (const item of resolved) {
          if (!item) continue;
          const k = `${item.type}:${item.id}`;
          if (seen.has(k)) continue;
          seen.add(k);
          out.push(item);
        }
        if (out.length < 3) return null;
        if (aiOn && typeof veraAi.writeBillboardCache === "function") {
          veraAi.writeBillboardCache(vid, source, out, sid, runKey, allowAdult);
        } else if (typeof veraAi !== "undefined" && typeof veraAi.readStore === "function" && typeof veraAi.writeStore === "function") {
          const stObj = veraAi.readStore("vera.billboardAi", 1);
          stObj.items[runKey] = { at: Date.now(), items: out };
          veraAi.writeStore("vera.billboardAi", stObj, 20, 6 * 3600000);
        }
        return out;
      })().finally(() => {
        if (this.billboardCurating.get(runKey) === task) this.billboardCurating.delete(runKey);
      });
      selfTask = task;
      this.billboardCurating.set(runKey, task);
      return task;
    },
  };
}
