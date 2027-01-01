// Shared by the desktop and TV title pages. No navigation or player side effects.
function createTitleModel(T = {}) {
    const DASH = "–";
    // ---- small formatting helpers (pure) ----
    function runtimeText(min) {
      const m = Math.round(Number(min) || 0);
      if (m <= 0) return "";
      if (m < 60) return `${m} min`;
      const h = Math.floor(m / 60), r = m % 60;
      return r ? `${h}h ${r}m` : `${h}h`;
    }
    function runtimeMinutes(text) {
      if (typeof text === "number") return text > 0 ? text : 0;
      const s = String(text || "").toLowerCase();
      const h = /(\d+)\s*h/.exec(s), m = /(\d+)\s*m/.exec(s);
      if (h || m) return (h ? Number(h[1]) * 60 : 0) + (m ? Number(m[1]) : 0);
      const n = parseInt(s, 10);
      return n > 0 ? n : 0;
    }
    function leftText(ms) {
      const min = Math.max(1, Math.round((Number(ms) || 0) / 60000));
      return `${runtimeText(min)} left`;
    }
    const initials = (name) => String(name || "").split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join("").toUpperCase();
    const epLabel = (v) => (v && v.season > 0 && v.episode > 0 ? `S${v.season} · E${v.episode}` : v && v.episode > 0 ? `E${v.episode}` : "");
    const ytThumb = (key) => `https://i.ytimg.com/vi/${encodeURIComponent(key)}/hqdefault.jpg`;
    const tmdbImg = (path, size) => (/^\/[\w.-]+$/.test(path || "") ? `https://image.tmdb.org/t/p/${size}${path}` : "");
    const isTt = (id) => /^tt\d+$/.test(String(id || ""));

    // Collection card subtitle (matches VeraCollectionRules.formatSubtitle 1:1)
    const COL_WEEKDAYS = ["Thursday", "Friday", "Saturday", "Sunday", "Monday", "Tuesday", "Wednesday"];
    const COL_MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    function daysSinceEpoch(y, m, d) {
      const yr = y - (m <= 2 ? 1 : 0);
      const era = Math.floor((yr >= 0 ? yr : yr - 399) / 400);
      const yoe = yr - era * 400;
      const doy = Math.floor((153 * (m + (m > 2 ? -3 : 9)) + 2) / 5) + d - 1;
      const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
      return era * 146097 + doe - 719468;
    }
    function parseYmd(iso) {
      const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso || "").trim());
      if (!m) return null;
      const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
      if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
      return [y, mo, d];
    }
    function localTodayIso() {
      const now = new Date();
      return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
    }
    function collectionSubtitle(item, todayIso = localTodayIso()) {
      const today = parseYmd(todayIso);
      const rel = parseYmd(item && item.releaseDate);
      if (today && rel) {
        const diff = daysSinceEpoch(rel[0], rel[1], rel[2]) - daysSinceEpoch(today[0], today[1], today[2]);
        if (diff > 0) {
          if (diff === 1) return { text: "Releases Tomorrow", upcoming: true };
          if (diff <= 6) {
            const wd = ((daysSinceEpoch(rel[0], rel[1], rel[2]) % 7) + 7) % 7;
            return { text: `Releases ${COL_WEEKDAYS[wd]}`, upcoming: true };
          }
          if (rel[0] === today[0]) return { text: `Releases ${COL_MONTHS[rel[1] - 1]} ${rel[2]}`, upcoming: true };
          return { text: `Releases ${COL_MONTHS[rel[1] - 1]} ${rel[2]}, ${rel[0]}`, upcoming: true };
        }
        // Full release date has arrived locally: never treat a cached upcoming flag as unreleased
        return { text: String(rel[0]), upcoming: false };
      }
      const yrMatch = /^(\d{4})/.exec(String((item && (item.year || item.releaseDate)) || "").trim());
      const yr = yrMatch ? yrMatch[1] : "";
      if ((item && item.upcoming) || (yr && today && Number(yr) > today[0])) {
        return { text: yr ? `Releases ${yr}` : "Coming soon", upcoming: true };
      }
      return { text: yr, upcoming: false };
    }

    // ---- what the title is, from Stremio's meta_details state (pure) ----
    function readyMeta(state) {
      const c = state && state.metaItem && state.metaItem.content;
      return c && c.type === "Ready" && c.content ? c.content : null;
    }
    function videosOf(meta) {
      return meta && Array.isArray(meta.videos) ? meta.videos : [];
    }
    function seasonsOf(meta) {
      const all = [...new Set(videosOf(meta).map((v) => Number(v.season)).filter((n) => Number.isFinite(n)))].sort((a, b) => a - b);
      const regular = all.filter((n) => n > 0);
      return regular.length ? regular : all;
    }
    function episodesOf(meta, season) {
      return videosOf(meta).filter((v) => Number(v.season) === Number(season))
        .sort((a, b) => (Number(a.episode) || 0) - (Number(b.episode) || 0));
    }
    const isOut = (v) => !v.upcoming && (!v.released || Date.parse(v.released) <= Date.now());
    function firstOut(videos) {
      if (typeof veraFirstOut === "function") return veraFirstOut(videos);
      return videos.filter((v) => v.season > 0 && isOut(v)).sort((a, b) => a.season - b.season || a.episode - b.episode)[0] || null;
    }
    function nextUp(videos, saved) {
      return typeof veraNextUp === "function" ? veraNextUp(videos, saved) : null;
    }

    // Play / Resume and the time left, all from the one saved position (the library item), so the button, the
    // episode's bar and its "left" always agree. A series opens on the season this points at.
    function resumeOf(type, meta, lib) {
      const st = (lib && lib.state) || {};
      const off = Number(st.timeOffset) || 0, dur = Number(st.duration) || 0;
      const ratio = dur > 0 ? off / dur : 0;
      const started = ratio > 0.005 && ratio < 0.95;
      if (type !== "series") {
        return started ? { kind: "resume", video: null, progress: ratio, leftMs: dur - off } : { kind: "play", video: null, progress: 0, leftMs: 0 };
      }
      const videos = videosOf(meta);
      if (!videos.length) return { kind: "play", video: null, progress: 0, leftMs: 0, fresh: true };
      const saved = st.video_id;
      const next = saved ? nextUp(videos, saved) : null;
      if (next) return { kind: "next", video: next, progress: 0, leftMs: 0 };
      const cur = saved ? videos.find((v) => v.id === saved) : null;
      if (cur) return started ? { kind: "resume", video: cur, progress: ratio, leftMs: dur - off } : { kind: "play", video: cur, progress: 0, leftMs: 0 };
      const sorted = videos.slice().sort((a, b) => (a.season || 0) - (b.season || 0) || (a.episode || 0) - (b.episode || 0));
      return { kind: "play", video: firstOut(videos) || sorted.find((v) => v.season > 0) || sorted[0], progress: 0, leftMs: 0, fresh: true };
    }
    function resumeLabel(r) {
      if (!r) return { text: "Play", sub: "" };
      const ep = epLabel(r.video);
      if (r.kind === "resume") return { text: `Resume${ep ? " " + ep : ""}`, sub: leftText(r.leftMs) };
      if (r.kind === "next" || (r.kind === "play" && !r.fresh && ep)) return { text: `Play ${ep}`.trim(), sub: "" };
      return { text: "Play", sub: "" };
    }

    function certOf(type, tmdb) {
      if (!tmdb) return "";
      const pick = (list, get) => {
        for (const country of ["US", "GB"]) {
          const hit = (list || []).find((x) => x && x.iso_3166_1 === country);
          const v = hit && get(hit);
          if (v) return v;
        }
        return "";
      };
      if (type === "movie") return pick(tmdb.release_dates && tmdb.release_dates.results, (x) => ((x.release_dates || []).find((r) => r && r.certification) || {}).certification);
      return pick(tmdb.content_ratings && tmdb.content_ratings.results, (x) => x.rating);
    }
    function linkNames(meta, category) {
      return (meta && Array.isArray(meta.links) ? meta.links : []).filter((l) => l && l.category === category).map((l) => String(l.name || "")).filter(Boolean);
    }
    function scoreOf(scores, source) {
      const s = (scores || []).find((x) => x && x.source === source);
      return s && s.value ? String(s.value) : "";
    }

    // The page's whole view model. snap: { type, id, meta, lib }. extra: { info, tmdb, catalog, scores, more } as they come.
    function buildModel(snap, extra = {}, overrides = {}) {
      const { type, id } = snap;
      const meta = snap.meta || {};
      const info = extra.info || {};
      const tmdb = extra.tmdb || null;
      const cat = extra.catalog && typeof extra.catalog === "object" ? extra.catalog : null;
      const lib = snap.lib || null;
      const series = type === "series";
      const st = (lib && lib.state) || {};
      const videos = videosOf(meta);
      const seasons = series ? seasonsOf(meta) : [];
      const name = meta.name || info.name || (tmdb && (tmdb.title || tmdb.name)) || "";
      const genres = (meta.genres && meta.genres.length ? meta.genres : info.genres && info.genres.length ? info.genres : linkNames(meta, "Genres")).slice(0, 3);
      const year = String(meta.releaseInfo || info.releaseInfo || (meta.released ? String(meta.released).slice(0, 4) : "")).replace(/-/g, DASH);
      const minutes = (tmdb && Number(tmdb.runtime)) || runtimeMinutes(meta.runtime || info.runtime) || (cat && Number(cat.runtime) > 0 ? Number(cat.runtime) : 0);
      const length = series ? (seasons.length ? `${seasons.length} ${seasons.length === 1 ? "Season" : "Seasons"}` : "") : runtimeText(minutes);
      const catScores = cat && cat.scores && typeof cat.scores === "object" ? cat.scores : null;
      const imdb = parseFloat(meta.imdbRating || info.imdbRating) || (catScores && catScores.imdb && Number(catScores.imdb.r) > 0 ? Number(catScores.imdb.r) : 0);
      const catRt = !extra.reviewsOff && catScores && catScores.rt && Number(catScores.rt.critic) > 0
        ? `${Math.round(Number(catScores.rt.critic))}%` : "";
      const catMc = !extra.reviewsOff && catScores && Number(catScores.mc) > 0
        ? String(Math.round(Number(catScores.mc))) : "";
      const catTmdb = catScores && catScores.tmdb && Number(catScores.tmdb.r) > 0 && Number(catScores.tmdb.v) > 0
        ? Number(catScores.tmdb.r).toFixed(1) : "";
      const ratings = {
        imdb: imdb > 0 ? imdb.toFixed(1) : DASH,
        rt: scoreOf(extra.scores, "tomatoes") || catRt || DASH,
        mc: scoreOf(extra.scores, "metacritic") || catMc || DASH,
        tmdb: tmdb && Number(tmdb.vote_average) > 0 && Number(tmdb.vote_count) > 0 ? Number(tmdb.vote_average).toFixed(1) : (catTmdb || DASH),
      };
      const crew = (tmdb && tmdb.credits && tmdb.credits.crew) || [];
      const makers = series
        ? ((tmdb && tmdb.created_by) || []).map((p) => ({ id: p.id, name: p.name, role: "Creator", photo: tmdbImg(p.profile_path, "w185") }))
        : crew.filter((p) => p && p.job === "Director").map((p) => ({ id: p.id, name: p.name, role: "Director", photo: tmdbImg(p.profile_path, "w185") }));
      const catPeople = !tmdb && cat && Array.isArray(cat.people) ? cat.people : [];
      const catMakers = !makers.length && cat
        ? (series
          ? (Array.isArray(cat.creators) ? cat.creators.map((n) => String(n || "").trim()).filter(Boolean) : [])
          : catPeople.filter((p) => p && p.role === "director" && p.name).map((p) => String(p.name).trim()))
        : [];
      const makerNames = makers.length ? makers.map((p) => p.name)
        : catMakers.length ? catMakers.slice(0, 2)
          : series ? linkNames(meta, "Writers").concat([].concat(meta.writer || [])).slice(0, 2)
            : linkNames(meta, "Directors").concat([].concat(meta.director || [])).slice(0, 2);
      const uniq = (list) => [...new Set(list.filter(Boolean))];
      const credit = { label: series ? "Created by" : uniq(makerNames).length > 1 ? "Directors" : "Director", names: uniq(makerNames).slice(0, 2) };
      const castTmdb = ((tmdb && tmdb.credits && tmdb.credits.cast) || []).slice(0, 12)
        .map((p) => ({ id: p.id, name: p.name, role: p.character || "", photo: tmdbImg(p.profile_path, "w185") }));
      const castMeta = (castTmdb.length ? [] : linkNames(meta, "Cast").concat([].concat(meta.cast || []))).slice(0, 12).map((n) => ({ id: null, name: n, role: "", photo: "" }));
      const people = [];
      const seenPeople = new Set();
      for (const p of [...makers.slice(0, 2), ...(makers.length ? [] : credit.names.map((n) => ({ id: null, name: n, role: series ? "Creator" : "Director", photo: "" }))), ...castTmdb, ...castMeta]) {
        if (!p || !p.name || seenPeople.has(p.name + "|" + p.role)) continue;
        seenPeople.add(p.name + "|" + p.role);
        people.push(p);
      }
      const animeSeries = series && (tmdb
        ? (Array.isArray(tmdb.genres) && tmdb.genres.some((g) => g && Number(g.id) === 16) &&
          (tmdb.original_language === "ja" || (Array.isArray(tmdb.origin_country) && tmdb.origin_country.includes("JP"))))
        : !!(cat && cat.isAnime));
      const rawNetworks = series
        ? (tmdb
          ? (tmdb.networks || []).map((b) => ({ kind: "network", id: b.id, name: b.name, logo: tmdbImg(b.logo_path, "w185"), country: b.origin_country || null }))
          : catPeople.filter((p) => p && p.role === "network" && p.name)
            .map((p) => ({ kind: "network", id: Number(String(p.id || "").split(":")[1]) || null, name: String(p.name).trim(), logo: "", country: null })))
        : [];
      const rawCompanies = tmdb
        ? (tmdb.production_companies || []).map((b) => ({ kind: "company", id: b.id, name: b.name, logo: tmdbImg(b.logo_path, "w185"), country: b.origin_country || null }))
        : catPeople.filter((p) => p && p.role === "company" && p.name).slice(0, 6)
          .map((p) => ({ kind: "company", id: Number(String(p.id || "").split(":")[1]) || null, name: String(p.name).trim(), logo: "", country: null }));
      const originCountries = tmdb && Array.isArray(tmdb.origin_country)
        ? tmdb.origin_country
        : (!tmdb && cat && typeof cat.country === "string" ? cat.country.split(/,\s*/).filter(Boolean) : []);
      const brandSelection = typeof selectBrandPills === "function"
        ? selectBrandPills(type, rawNetworks, rawCompanies, { anime: animeSeries, originCountries })
        : { heading: series ? (rawNetworks.length > 1 ? "Networks" : "Network") : "Production", pills: (series ? rawNetworks : rawCompanies).slice(0, 4) };
      const brandList = brandSelection.pills;
      const brandHeading = brandSelection.heading;
      const fallbackRel = meta.released || info.released || null;
      const movieRelease = !series && typeof extractMovieRelease === "function"
        ? (tmdb
          ? extractMovieRelease(tmdb, fallbackRel)
          : (cat && (cat.releaseDate || cat.digitalDate || cat.theatricalConfirmed)
            ? {
                status: cat.status || null,
                theatricalDate: cat.releaseDate || (extractMovieRelease(null, fallbackRel)?.theatricalDate || null),
                onlineDate: cat.digitalDate || null,
                theatricalConfirmed: !!cat.theatricalConfirmed,
              }
            : extractMovieRelease(null, fallbackRel)))
        : null;
      const releaseVerdict = !series && typeof classifyMovieRelease === "function"
        ? classifyMovieRelease(movieRelease, { streamState: extra.streamState || "pending" })
        : null;
      const releaseBadge = releaseVerdict && typeof formatReleaseBadge === "function"
        ? formatReleaseBadge(releaseVerdict)
        : null;
      const playAt = resumeOf(type, meta, lib);
      const comingAt = typeof comingWhen === "function" ? comingWhen({
        type,
        status: meta.status || info.status || (series && tmdb ? tmdb.status : ""),
        released: meta.released || info.released || (series && tmdb ? tmdb.first_air_date : null),
        year: meta.releaseInfo || info.releaseInfo,
        episodes: videos,
        release: movieRelease,
        streamState: extra.streamState || "pending",
        // (any progress at all: Resume itself starts only after a while)
        started: playAt.kind !== "play" || Number(st.timeOffset) > 0 || Number(st.timesWatched) > 0 || Number(st.flaggedWatched) > 0 ||
          videos.some((v) => v.watched || Number(v.progress) > 0),
      }) : null;
      const coming = comingAt == null ? "" : comingLabel(comingAt);
      const more = extra.more || {};
      const vids = (more.videos && more.videos.length ? more.videos
        : (meta.trailerStreams || []).filter((t) => t && t.ytId).map((t) => ({ key: t.ytId, name: t.title || "Trailer", type: "Trailer" }))
          .concat((meta.trailers || []).filter((t) => t && t.source).map((t) => ({ key: t.source, name: "Trailer", type: t.type || "Trailer" }))))
        .filter((v, i, all) => v && v.key && all.findIndex((x) => x.key === v.key) === i).slice(0, 12);
      const rawCol = more.collection && more.collection.name && Array.isArray(more.collection.items)
        ? more.collection.items.filter((x) => x && x.id).slice(0, 24)
        : [];
      const collection = rawCol.length >= 2 ? { name: String(more.collection.name), items: rawCol } : null;
      const colIds = new Set(collection ? collection.items.map((x) => x.id) : []);
      const like = (more.like || []).filter((x) => x && x.id && x.id !== id && !colIds.has(x.id)).slice(0, 20);
      const seasonPosters = new Map(((tmdb && tmdb.seasons) || []).map((s) => [Number(s.season_number), tmdbImg(s.poster_path, "w342")]));
      const inList = "inList" in overrides ? overrides.inList : !!(lib && !lib.removed && !lib.temp);
      const outEpisodes = videos.filter((v) => v.season > 0 && isOut(v));
      const epWatched = (v) => (overrides.episodes && v.id in overrides.episodes ? overrides.episodes[v.id] : "watched" in overrides && series ? overrides.watched : !!v.watched);
      const watched = "watched" in overrides ? overrides.watched
        : series ? outEpisodes.length > 0 && outEpisodes.every(epWatched)
          : !!(lib && (Number(st.timesWatched) > 0 || Number(st.flaggedWatched) > 0));
      return {
        type, id, series, name,
        imdbId: isTt(id) ? id : info.imdbId || (meta.imdb_id && isTt(meta.imdb_id) ? meta.imdb_id : null),
        logo: meta.logo || info.logo || "",
        background: typeof T.capImg === "function" ? T.capImg(meta.background || info.background || "", "backdrop") : (meta.background || info.background || ""),
        poster: typeof T.capImg === "function" ? T.capImg(meta.poster || info.poster || "", "poster") : (meta.poster || info.poster || ""),
        year, length, genres, cert: certOf(type, tmdb) || (cat && typeof cat.cert === "string" ? cat.cert.trim() : ""), ratings,
        summary: String(meta.description || info.description || (tmdb && tmdb.overview) || (cat && cat.overview) || ""),
        credit, people, brands: brandList, brandHeading, coming,
        // (not said twice: "Coming ..." is on the button then)
        releaseBadge: coming && releaseVerdict && releaseVerdict.kind === "upcoming" ? null : releaseBadge,
        videos: vids, collection, like,
        seasons, seasonPosters, videosAll: videos,
        resume: playAt,
        inList, watched, epWatched,
        runtimeMin: minutes,
        raw: { meta, lib },
      };
    }
    return { runtimeText, runtimeMinutes, leftText, initials, epLabel, ytThumb, tmdbImg, isTt, readyMeta, videosOf, seasonsOf, episodesOf, isOut, firstOut, nextUp, resumeOf, resumeLabel, certOf, linkNames, scoreOf, collectionSubtitle, localTodayIso, buildModel };
}
