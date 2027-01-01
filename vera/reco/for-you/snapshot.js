// Vera: zero-network profile taste snapshot and Home cross-row deduplication helpers (extracted from for-you.js).
// Shared by Smarter Billboard curation, Personalized Moods, and Home's For You rows.
import { resolveHost } from "../host.js";

export function createTasteSnapshot(deps = {}) {
  const host = resolveHost(deps.host);
  const veraSearch = deps.search;
  const veraTags = deps.tags;
  const veraSignals = deps.signals;
  const veraTaste = deps.taste;
  const veraAi = deps.ai;
  const veraGenres = deps.genres;
  const veraWatch = deps.watch;

  return {
    // (REV 136) Home's rows across each other: titles another row already shows go to the end of this one, in their
    // order. Never drops a title, and hands back the same list when nothing moves.
    demoteCrossRow(items, claimed, idOf = (x) => x && (x.id || x._id)) {
      if (!Array.isArray(items) || !items.length || !claimed || !claimed.size) return items;
      const fresh = [], dupes = [];
      for (const x of items) (claimed.has(idOf(x)) ? dupes : fresh).push(x);
      return dupes.length ? [...fresh, ...dupes] : items;
    },

    // (REV 136) The IMDb ids at the top of this profile's cached For you (20 films and 20 series) and New for you (20),
    // under the same checks Home's billboard reads the cache with; empty sets when it isn't this profile's or is stale
    cachedForYouIds(viewerId = null, stremioId = undefined, now = Date.now()) {
      const out = { list: new Set(), fresh: new Set(), all: new Set() };
      const cfg = host.settings();
      if (cfg.forYou === false) return out;
      const cur = host.viewer.current();
      const vid = viewerId || (cur ? cur.id : null);
      if (cur && cur.id === vid && host.viewer.isKids()) return out;
      const sid = stremioId !== undefined ? (stremioId || null) : ((cur && cur.stremioId) || null);
      const allowAdult = !host.viewer.isKids() && !(host.viewer.kidsAge() > 0) && typeof host.viewer.allowAdult === "function" && host.viewer.allowAdult() === true;
      let fy = null;
      try { fy = JSON.parse(host.local.getItem("dxbi.forYou") || "null"); } catch (_) { fy = null; }
      if (!fy || typeof fy !== "object") return out;
      if (!(fy.vera === 8 || fy.vera === 9 || fy.vera === 10 || fy.vera === 11 || fy.vera === 12)) return out;
      if (!(now - Number(fy.t) < 24 * 3600e3)) return out;
      const fySig = String(fy.sig || "");
      if (!vid || !fySig.startsWith(vid + "|")) return out;
      if (!allowAdult && /(?:^|\|)ad(?:\||$)/.test(fySig)) return out;
      if ((fy.profile || null) !== (sid || null)) return out;
      const ok = (x) => x && /^tt\d+$/.test(x._id || "");
      if (Array.isArray(fy.list)) {
        let films = 0, series = 0;
        for (const x of fy.list) {
          if (!ok(x)) continue;
          if (x.type === "movie" && films < 20) { films++; out.list.add(x._id); }
          else if (x.type === "series" && series < 20) { series++; out.list.add(x._id); }
          if (films >= 20 && series >= 20) break;
        }
      }
      if (Array.isArray(fy.fresh)) {
        for (const x of fy.fresh) {
          if (out.fresh.size >= 20) break;
          if (ok(x)) out.fresh.add(x._id);
        }
      }
      for (const id of out.list) out.all.add(id);
      for (const id of out.fresh) out.all.add(id);
      return out;
    },

    // (REV 136) The IMDb ids of the (up to six) titles on Home's billboard for the profile on screen: its cached AI
    // billboard, else the billboard shown when it's this profile's. Empty on a kids profile or when unsure.
    activeBillboardIds() {
      const out = new Set();
      const cfg = host.settings();
      if (cfg.billboard === false) return out;
      const cur = host.viewer.current();
      if (!cur || host.viewer.isKids()) return out;
      const take = (list) => {
        for (const x of list || []) {
          if (out.size >= 6) break;
          const id = x && (x.id || x._id);
          if (typeof id === "string" && /^tt\d+$/.test(id)) out.add(id);
        }
      };
      const source = cfg.billboardSource || "mixed";
      const stremioId = cur.stremioId || null;
      const allowAdult = !!(host.viewer.allowAdult && host.viewer.allowAdult());
      try {
        if (typeof veraAi !== "undefined" && veraAi && typeof veraAi.readBillboardCache === "function") {
          const cached = veraAi.readBillboardCache(cur.id, source, stremioId, allowAdult);
          if (Array.isArray(cached) && cached.length) {
            take(cached);
            if (out.size) return out;
          }
        }
        // (hero.veraMeta.owner is the billboard's "<viewer>:<Stremio profile>:<source>[:ad]", dxbi.plugin.js)
        const h = host.hero();
        if (h && Array.isArray(h.items) && h.veraMeta) {
          const heroOwner = `${cur.id || "anon"}:${stremioId || ""}:${source}${allowAdult ? ":ad" : ""}`;
          const watchOwner = typeof veraWatch !== "undefined" && veraWatch && typeof veraWatch.owner === "function" ? veraWatch.owner().key : null;
          if (h.veraMeta.owner === heroOwner || (watchOwner && h.veraMeta.owner === watchOwner)) take(h.items);
        }
      } catch (_) { return new Set(); }
      return out;
    },

    // Reusable zero-TMDB taste snapshot (REV 82): summarizes the active profile's history, watchlist,
    // hidden titles, dwell/impression signals, and local TMDB metadata cache with zero network calls.
    // Shared by Smarter Billboard curation (Stage 1) and Personalized Moods (Stage 2).
    tasteSnapshot(viewerId = null, now = Date.now()) {
      const cur = host.viewer.current();
      const vid = viewerId || (cur ? cur.id : null);
      // Only read live active-profile data when vid matches the current viewer and Stremio's library belongs to this profile.
      const isCurrent = !cur || !vid || cur.id === vid;
      const libPending = veraSearch && typeof veraSearch.libraryState === "function" && (veraSearch.libraryState() === "theirs" || (typeof veraSearch.libraryOnItsWay === "function" && veraSearch.libraryOnItsWay()));
      const history = isCurrent && !libPending && host.hasHistory() ? (host.history() || []) : [];
      const hiddenKey = isCurrent ? host.viewer.key("hidden") : null;
      const hiddenEntries = hiddenKey ? (host.storage.get(hiddenKey, null) || []) : [];
      const mem = typeof veraTags !== "undefined" && veraTags ? veraTags.readTmdbMem() : (() => { try { return JSON.parse(host.local.getItem("vera.forYouTmdb") || "null"); } catch (_) { return null; } })();
      const idsMap = (mem && mem.ids && typeof mem.ids === "object") ? mem.ids : {};
      const imdbMap = (mem && mem.imdb && typeof mem.imdb === "object") ? mem.imdb : {};
      const t = (s) => veraTaste.tasteTime(s);
      const marks = typeof veraWatch._marksRead === "function" ? veraWatch._marksRead(vid, true) : veraWatch.marks(vid);
      const hasWatchOf = typeof veraWatch.of === "function" && typeof veraWatch.engagedFrom === "function";
      const gNames = (gs) => (Array.isArray(gs) ? gs : []).map((g) => veraGenres.TMDB_GENRE_NAMES[g] || (typeof g === "string" ? g : "")).filter(Boolean).slice(0, 3);
      const watchedImdbIds = new Set();
      const hiddenImdbIds = new Set();
      const libraryImdbIds = new Set();
      for (const h of hiddenEntries) {
        const id = String((h && h.key) || "").split(":").slice(1).join(":");
        if (id) { hiddenImdbIds.add(id); libraryImdbIds.add(id); }
      }
      const watchedRaw = [], savedRaw = [], droppedRaw = [];
      let movieW = 0, seriesW = 0;
      const genreWeights = new Map(), langWeights = new Map();
      const multiGenreWeights = new Map();
      let totalTasteW = 0;
      const tagSnap = veraTags.snapshot();
      const addMultiGenre = (entry, w) => {
        if (!entry || !Array.isArray(entry.tags) || !entry.tags.length) return;
        const tags = entry.tags;
        if (tags.length === 1) {
          const gk = veraGenres.genreKey(tags[0]);
          if (gk) multiGenreWeights.set(gk, (multiGenreWeights.get(gk) || 0) + w * 0.35);
          return;
        }
        const seenG = new Set();
        for (let i = 0; i < tags.length; i++) {
          const gk = veraGenres.genreKey(tags[i]);
          if (gk && !seenG.has(gk)) { seenG.add(gk); multiGenreWeights.set(gk, (multiGenreWeights.get(gk) || 0) + w * 0.35); }
        }
      };
      const sid = isCurrent && cur ? (cur.stremioId || null) : null;
      const signals = isCurrent ? veraSignals.forYouSignalsFor(vid, sid) : {};
      // (REV 136: the titles that count are gathered first, then weighed per kind on two timescales as forYou does)
      const counted = [];
      // (RecommendationSpec.lean, titleDismissed: forYou's own set, signal-only dismissals included)
      const dismissedImdbIds = isCurrent ? veraSignals.activeDismissedIds(vid, sid, history, now, marks, signals) : new Set();
      const hasMarks = marks && marks.size > 0;
      for (let idx = 0; idx < history.length; idx++) {
        const item = history[idx];
        if (!item || (item.type !== "movie" && item.type !== "series")) continue;
        const id = item._id;
        if (typeof id !== "string" || id.charCodeAt(0) !== 116 || id.charCodeAt(1) !== 116 || !/^tt\d+$/.test(id)) continue;
        libraryImdbIds.add(id);
        const meta = idsMap[id] || null;
        const isDismissed = dismissedImdbIds.size > 0 && dismissedImdbIds.has(id);
        const p = hasWatchOf ? veraWatch.of(item, now, marks) : null;
        const rawE = p ? veraWatch.engagedFrom(item, p, now, marks) : veraWatch.engaged(item, now, marks);
        const lastWatched = item.state && item.state.lastWatched;
        if (veraTaste.tasteIsSavedWatchlist(item, rawE, marks)) {
          if (!isDismissed) counted.push({ item, meta, p, saved: true, e: veraTaste.TASTE_SAVED_WEIGHT, d: veraTaste.tasteSavedAgeDays(item, now), ts: veraTaste.tasteSavedTime(item), marked: false, boost: 1 });
        } else if ((lastWatched || rawE > 0) && veraTaste.tasteHasWatchActivity(item, rawE)) {
          watchedImdbIds.add(id);
          const e = isDismissed ? 0 : rawE;
          const lwTs = lastWatched ? t(lastWatched) : 0;
          const ageDays = lastWatched ? Math.max(0, now - lwTs) / 86400000 : veraTaste.tasteSavedAgeDays(item, now);
          if (e > 0) {
            const boost = p ? (p.again ? veraTaste.TASTE_REWATCH_BOOST : 1) : veraTaste.tasteRewatchBoost(item, now, marks);
            counted.push({ item, meta, p, saved: false, e, d: ageDays, ts: lwTs, marked: !!(hasMarks && marks.get(id)?.[1] === 1), boost });
          } else if (!isDismissed && !veraWatch.unmarked(item, marks) && veraTaste.tasteIsDropped(item, rawE, ageDays)) {
            droppedRaw.push({ at: lwTs, name: item.name, meta, id, type: item.type });
          }
        }
      }
      const movieCounted = [], seriesCounted = [];
      for (let i = 0; i < counted.length; i++) {
        const x = counted[i];
        if (x.item.type === "movie") movieCounted.push(x); else seriesCounted.push(x);
      }
      const movieWs = veraTaste.tasteTwoTimescaleWeights(movieCounted, { longHalfLife: 200, shortHalfLife: 21 });
      const seriesWs = veraTaste.tasteTwoTimescaleWeights(seriesCounted, { longHalfLife: 200, shortHalfLife: 21 });
      const genreWeightsByType = { movie: new Map(), series: new Map() };
      // (what the billboard's taste search starts from and keeps away from: For You's seeds, without a TMDB lookup.
      // tmdbId 0: not known on this device)
      const seeds = { movie: [], series: [] }, negSeeds = { movie: [], series: [] };
      const tmdbOf = (type, id) => Number((idsMap[id] && idsMap[id][0]) || tagSnap.tmdbIdForImdb(type, id)) || 0;
      const hasAnyTags = tagSnap.hasAny !== false;
      let mi = 0, si = 0;
      for (let i = 0; i < counted.length; i++) {
        const x = counted[i];
        const { item, meta } = x;
        const isMovie = item.type === "movie";
        const w = (isMovie ? movieWs[mi++] : seriesWs[si++]) || 0;
        if (isMovie) movieW += w; else seriesW += w;
        if (meta) {
          totalTasteW += w;
          const mGenres = meta[1];
          if (mGenres) {
            const byType = isMovie ? genreWeightsByType.movie : genreWeightsByType.series;
            for (let j = 0; j < mGenres.length; j++) {
              const g = mGenres[j];
              genreWeights.set(g, (genreWeights.get(g) || 0) + w);
              byType.set(g, (byType.get(g) || 0) + w);
            }
          }
          if (meta[2]) langWeights.set(meta[2], (langWeights.get(meta[2]) || 0) + w);
        }
        if (w > 0) seeds[item.type].push({ imdbId: item._id, tmdbId: tmdbOf(item.type, item._id), w });
        const tmdbId = hasAnyTags ? ((meta && meta[0]) || tagSnap.tmdbIdForImdb(item.type, item._id)) : null;
        const tagEntry = tmdbId ? tagSnap.tagFor(item.type, tmdbId, now) : null;
        if (tagEntry) addMultiGenre(tagEntry, w);
        if (!item.name) continue;
        if (!x.saved) watchedRaw.push({ w, item, meta, p: x.p, tagEntry });
        else savedRaw.push({ at: x.ts, item, meta, tagEntry });
      }
      for (const [id, rec] of Object.entries(signals || {})) {
        if (!rec || !seeds[rec.type] || !/^tt\d+$/.test(id)) continue;
        if (dismissedImdbIds.has(id)) negSeeds[rec.type].push({ imdbId: id, tmdbId: tmdbOf(rec.type, id) });
        else if (!libraryImdbIds.has(id) && veraTaste.tasteIsExplicitLiked(rec)) {
          seeds[rec.type].push({ imdbId: id, tmdbId: tmdbOf(rec.type, id), w: veraTaste.tasteWeight(0.85, Math.max(0, now - Number(rec.likedAt || 0)) / 86400000, 200) * 1.2 });
        }
      }
      for (const d of [...droppedRaw].sort((a, b) => b.at - a.at)) negSeeds[d.type].push({ imdbId: d.id, tmdbId: tmdbOf(d.type, d.id) });
      for (const list of Object.values(seeds)) list.sort((a, b) => b.w - a.w);
      const hardExcludeImdbIds = new Set([...hiddenImdbIds, ...dismissedImdbIds]);
      const excludeImdbIds = new Set([...watchedImdbIds, ...hardExcludeImdbIds]);
      const excludeTmdbKeys = new Set();
      const hardExcludeTmdbKeys = new Set();
      for (let i = 0; i < history.length; i++) {
        const item = history[i];
        if (!item) continue;
        const rawId = item._id;
        if (typeof rawId === "string" && rawId.startsWith("tmdb:")) {
          const tm = /^tmdb:(\d+)$/.exec(rawId);
          if (tm) {
            const n = Number(tm[1]);
            if (Number.isInteger(n) && n > 0 && (item.type === "movie" || item.type === "series") && item.state && item.state.lastWatched) excludeTmdbKeys.add(`${item.type === "movie" ? "movie" : "tv"}/${n}`);
            continue;
          }
        }
        if (!excludeImdbIds.has(rawId)) continue;
        const meta = idsMap[rawId];
        if (meta && meta[0]) {
          const tKey = `${item.type === "movie" ? "movie" : "tv"}/${meta[0]}`;
          excludeTmdbKeys.add(tKey);
          if (hardExcludeImdbIds.has(rawId)) hardExcludeTmdbKeys.add(tKey);
        }
      }
      for (const id of dismissedImdbIds) {
        const meta = idsMap[id];
        if (!meta || !meta[0]) continue;
        const ty = signals && signals[id] ? signals[id].type : "";
        if (ty !== "movie" && ty !== "series") continue;
        const tKey = `${ty === "movie" ? "movie" : "tv"}/${meta[0]}`;
        excludeTmdbKeys.add(tKey);
        hardExcludeTmdbKeys.add(tKey);
      }
      for (const [k, tt] of Object.entries(imdbMap)) {
        if (tt && excludeImdbIds.has(tt)) {
          excludeTmdbKeys.add(k);
          if (hardExcludeImdbIds.has(tt)) hardExcludeTmdbKeys.add(k);
        }
      }
      const searchImdb = host.storage.get("searchImdb", null) || {};
      for (const [k, tt] of Object.entries(searchImdb)) {
        if (!tt || !excludeImdbIds.has(tt)) continue;
        const colon = k.indexOf(":");
        if (colon > 0) {
          const tKey = `${k.slice(0, colon)}/${k.slice(colon + 1)}`;
          excludeTmdbKeys.add(tKey);
          if (hardExcludeImdbIds.has(tt)) hardExcludeTmdbKeys.add(tKey);
        }
      }
      const sec = isCurrent && typeof this.tasteSeconds === "function" ? this.tasteSeconds() : {};
      const topHours = Object.entries(sec)
        .filter(([, s]) => s >= 3600)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 5)
        .map(([g, s]) => `${g} ${Math.round(s / 3600)}h`);
      const idfScore = new Map();
      for (const type of ["movie", "series"]) {
        for (const [g, w] of genreWeightsByType[type]) idfScore.set(g, (idfScore.get(g) || 0) + w * veraTaste.tasteGenreIdf(g, type));
      }
      const topGenreIds = [...idfScore.entries()]
        .sort((a, b) => b[1] - a[1])
        .map(([g]) => Number(g))
        .filter((g) => Number.isInteger(g) && g > 0)
        .slice(0, 5);
      let topGenres = [...genreWeights.entries()]
        .sort((a, b) => b[1] - a[1])
        .map(([g]) => veraGenres.TMDB_GENRE_NAMES[g])
        .filter(Boolean);
      if (multiGenreWeights.size) {
        const nice = { action: "Action", adventure: "Adventure", animation: "Animation", comedy: "Comedy", crime: "Crime", documentary: "Documentary", drama: "Drama", family: "Family", fantasy: "Fantasy", history: "History", horror: "Horror", music: "Music", mystery: "Mystery", romance: "Romance", scifi: "Sci-Fi", thriller: "Thriller", war: "War", western: "Western" };
        const extraTop = [...multiGenreWeights.entries()].sort((a, b) => b[1] - a[1]).map(([k]) => nice[k]).filter(Boolean);
        topGenres = [...topGenres, ...extraTop];
      }
      if (!topGenres.length && topHours.length) {
        topGenres = Object.entries(sec).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([g]) => g);
      }
      topGenres = [...new Set(topGenres)].slice(0, 5);
      const topLangs = totalTasteW > 0
        ? [...langWeights.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([lg, w]) => `${lg} ${Math.round((w / totalTasteW) * 100)}%`)
        : [];
      const { interested: explored, passedOver } = veraTaste.tasteSignalLists(signals, libraryImdbIds, 10);
      const hidden = [...hiddenEntries]
        .sort((a, b) => (Number(b && b.at) || 0) - (Number(a && a.at) || 0))
        .map((x) => String((x && x.name) || "").trim())
        .filter(Boolean)
        .slice(0, 15);
      const totalSplit = movieW + seriesW;
      const formatTagFields = (entry) => entry
        ? { tags: Array.isArray(entry.tags) ? entry.tags.slice(0, 4) : [], tagHint: veraTags.formatTagHint(entry, 4).trim() }
        : { tags: [], tagHint: "" };
      const topWatched = watchedRaw.sort((a, b) => b.w - a.w).slice(0, 18).map(({ item, meta, p, tagEntry }) => {
        const tf = formatTagFields(tagEntry);
        const eng = p && typeof veraWatch.labelFrom === "function" ? veraWatch.labelFrom(item, p, now) : veraWatch.label(item, now, marks);
        return { imdbId: item._id, name: item.name, type: item.type, genres: meta ? gNames(meta[1]) : [], lang: meta ? meta[2] || "" : "", eng, tags: tf.tags, tagHint: tf.tagHint };
      });
      const topSaved = savedRaw.sort((a, b) => b.at - a.at).slice(0, 12).map(({ item, meta, tagEntry }) => {
        const tf = formatTagFields(tagEntry);
        return { imdbId: item._id, name: item.name, type: item.type, genres: meta ? gNames(meta[1]) : [], lang: meta ? meta[2] || "" : "", tags: tf.tags, tagHint: tf.tagHint };
      });
      const snapItems = watchedRaw.map(({ w, item, meta, tagEntry }) => ({
        weight: w,
        name: item.name,
        saved: false,
        genres: (meta && Array.isArray(meta[1])) ? meta[1] : [],
        lang: (meta && meta[2]) || "",
        year: (meta && Number(meta[3])) || (tagEntry && Number(tagEntry.year)) || 0,
        tags: tagEntry && Array.isArray(tagEntry.tags) ? tagEntry.tags : [],
        net: (tagEntry && tagEntry.net) || "",
        creators: tagEntry && Array.isArray(tagEntry.creators) ? tagEntry.creators : [],
      }));
      const clusters = typeof veraTaste.tasteBuildClusters === "function"
        ? veraTaste.tasteBuildClusters(snapItems, movieW >= seriesW ? "movie" : "series", { maxClusters: 4 })
        : [];
      const creatorAcc = new Map(), netAcc = new Map();
      for (const it of snapItems) {
        for (const cr of it.creators || []) {
          const nm = Array.isArray(cr) ? cr[1] : "";
          if (nm) creatorAcc.set(nm, (creatorAcc.get(nm) || 0) + it.weight);
        }
        if (it.net) netAcc.set(it.net, (netAcc.get(it.net) || 0) + it.weight);
      }
      const topCreators = [...creatorAcc.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([nm]) => nm);
      const topNets = [...netAcc.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([nm]) => nm);
      const liked = Object.entries(signals || {})
        .filter(([, rec]) => rec && rec.name && typeof veraTaste.tasteIsExplicitLiked === "function" && veraTaste.tasteIsExplicitLiked(rec))
        .sort((a, b) => (Number(b[1].likedAt) || 0) - (Number(a[1].likedAt) || 0))
        .slice(0, 10)
        .map(([, rec]) => rec.name);
      const multiLangs = typeof veraTaste.tasteLanguageShares === "function"
        ? veraTaste.tasteLanguageShares(langWeights, totalTasteW, 0.12)
        : [];
      const genreDist = typeof veraTaste.tasteGenreDist === "function"
        ? veraTaste.tasteGenreDist(snapItems)
        : new Map();
      const negGenres = new Map(), negLangs = new Map();
      const addNegative = (meta, weight) => {
        if (!meta) return;
        const genres = Array.isArray(meta[1]) ? meta[1] : [];
        for (const g of genres) negGenres.set(Number(g), (negGenres.get(Number(g)) || 0) + weight / genres.length);
        const lang = meta[2];
        if (lang) negLangs.set(lang, (negLangs.get(lang) || 0) + weight);
      };
      for (const { meta } of droppedRaw) addNegative(meta, 0.65);
      for (const id of hardExcludeImdbIds) addNegative(idsMap[id], 0.9);
      for (const [id, rec] of Object.entries(signals)) {
        if (!hardExcludeImdbIds.has(id) && (veraTaste.tasteClassifySignal(rec) === "passedOver" || Number(rec?.bouncedAt) > 0)) addNegative(idsMap[id], 0.45);
      }
      const normalize = (weights, total) => new Map([...weights].map(([k, w]) => [k, w / Math.max(1, total)]));
      const sum = (weights) => [...weights.values()].reduce((total, w) => total + w, 0);
      return {
        viewerId: vid,
        watched: topWatched,
        saved: topSaved,
        dropped: droppedRaw.sort((a, b) => b.at - a.at).slice(0, 10).map((x) => x.name),
        hidden,
        explored,
        passedOver,
        liked,
        topGenres,
        topGenreIds,
        topLangs,
        multiLangs,
        topHours,
        topCreators,
        topNets,
        clusters,
        genreDist,
        negGenres: normalize(negGenres, sum(negGenres)),
        negLangs: normalize(negLangs, sum(negLangs)),
        posGenres: normalize(new Map([...genreWeights].map(([g, w]) => [Number(g), w])), totalTasteW),
        posLangs: normalize(langWeights, totalTasteW),
        movieShare: totalSplit > 0 ? movieW / totalSplit : 0.5,
        watchedImdbIds,
        hiddenImdbIds,
        dismissedImdbIds,
        excludeImdbIds,
        libraryImdbIds,
        excludeTmdbKeys,
        hardExcludeTmdbKeys,
        seeds,
        negSeeds,
      };
    },
  };
}
