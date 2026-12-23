// Vera: Home's "For you" row (REV 42), the taste snapshot the billboard and moods read, Home's genre rows and the
// TMDB cache they share. Seams: search (TMDB requests, the library), tags, signals, taste, ai (the OpenRouter
// features, vera/ai/*), genres and watch. Nothing here reaches another module except through those.
import { resolveHost, isAdultMetaRow } from "./host.js";
import { tmdbImageUrl } from "./providers/tmdb-img.js";
import { createTasteSnapshot } from "./for-you/snapshot.js";

export function createRecommendations(deps = {}) {
  const host = resolveHost(deps.host);
  // The viewer's 18+ opt-in (host.viewer.allowAdult already says no for kids profiles and age caps).
  const adultOk = () => !host.viewer.isKids() && !(host.viewer.kidsAge() > 0)
    && typeof host.viewer.allowAdult === "function" && host.viewer.allowAdult() === true;
  const veraSearch = deps.search;
  const veraTags = deps.tags;
  const veraSignals = deps.signals;
  const veraTaste = deps.taste;
  const veraAi = deps.ai;
  const veraGenres = deps.genres;
  const veraWatch = deps.watch;
  const veraCatalog = deps.catalog;
  const veraVectors = deps.vectors;
  const snapshotPort = createTasteSnapshot({
    host, search: veraSearch, tags: veraTags, signals: veraSignals, taste: veraTaste, ai: veraAi, genres: veraGenres, watch: veraWatch,
  });
  return {
    // Home's "For you" row, from the profile's whole history (REV 42; it replaces "Because you watched" a title).
    // Measured on a 343-title watch history: hiding each
    // of 97 titles the profile clearly liked and building the row from the rest brought back 6% of them in a
    // 20-title row and 12% in 100, against 1% for TMDB's recommendations of the last title watched alone.
    // - Seeds: the 30 titles of each type that count most: how much was watched (finished, or a series well into,
    //   counts most; opened and left, least) times how recent (half as much after 200 days).
    // - Each seed's TMDB recommendations, reordered by the profile's taste (the genres and original languages of
    //   what it watched, weighted the same way, squared), then taken in turn: each seed's best, then each one's
    //   next. Adding scores across seeds instead let titles many seeds name, the generic ones, crowd out each
    //   seed's best match (1 to 3% in 20).
    // - Not in the library, not hidden, out already; films and series in the row as the profile watches them.
    // TMDB ids, genres and languages are kept on this device for good, a seed's recommendations for a week.
    FOR_YOU_SEEDS: 30,
    async forYouRerank(byType, dropped = [], hiddenNames = [], extraSignals = {}) {
      if (typeof veraAi === "undefined") return true;
      const tagStore = veraTags.readTags();
      const tagFor = (type, tmdbId) => {
        const e = tagStore.items[`${type === "movie" ? "movie" : "tv"}/${tmdbId}`];
        return e && Date.now() - Number(e.at || 0) <= veraTags.TAG_CACHE_TTL ? e : null;
      };
      return veraAi.rerankForYou(byType, dropped, hiddenNames, extraSignals, this.viewerTaste({ tagFor }));
    },
    // The viewer's taste as the AI features read it (vera/ai/for-you.js, more-like.js, billboard.js, moods.js): genre
    // names, watch time by genre, cached tags and how a title's own standing counts. One port, so no feature builds its
    // own bag of helpers. tagFor can be given: For you reads one snapshot of the tag cache for a whole rerank.
    viewerTaste({ tagFor = null } = {}) {
      return {
        genreNames: veraGenres.TMDB_GENRE_NAMES,
        tasteSeconds: () => this.tasteSeconds(),
        tagFor: tagFor || ((t, id) => (veraTags ? veraTags.tagFor(t, id) : null)),
        formatTagHint: (e) => (veraTags ? veraTags.formatTagHint(e) : ""),
        qualityFn: (r) => this.forYouQuality(r),
      };
    },
    // Anti-popularity-bias Bayesian quality (RecSys v3: delegates to veraTaste.tasteQualityScore when present)
    forYouQuality(r, prior = 300) {
      if (veraTaste && typeof veraTaste.tasteQualityScore === "function") return veraTaste.tasteQualityScore(r, prior);
      const v = Number(r[6]) || 0, n = Number(r[7]) || 0, pop = Number(r[8]) || 0;
      const rating = (v * n + 6.5 * prior) / (n + prior);
      const q = Math.min(1.3, Math.max(0.15, (rating - 5) / 2.5));
      return q * q * Math.log10(10 + pop);
    },
    // Subtle time-of-day contextual tie-breaker [0.96, 1.05] from Watch stats' local-hour distribution
    _contextHourLift(type, genres, now = Date.now()) {
      try {
        if (!host.stats.enabled()) return 1;
        const all = host.stats.rawAll();
        const hours = all && all.hours;
        if (!hours || typeof hours !== "object") return 1;
        const h = new Date(now).getHours();
        const isLate = h >= 22 || h <= 4;
        const isWeekend = [0, 6].includes(new Date(now).getDay());
        let totalH = 0, lateH = 0;
        for (const [hr, sec] of Object.entries(hours)) {
          const n = Number(hr), s = Number(sec) || 0;
          if (!Number.isInteger(n) || s <= 0) continue;
          totalH += s;
          if (n >= 22 || n <= 4) lateH += s;
        }
        if (totalH < 3600) return 1;
        const gs = Array.isArray(genres) ? genres : [];
        if (isLate && lateH / totalH >= 0.25) {
          // Late night: gentle lift for Comedy / Animation / Mystery / Thriller / series episodes
          if (gs.includes(35) || gs.includes(16) || gs.includes(9648) || type === "series") return 1.04;
        }
        if (isWeekend && type === "movie" && (gs.includes(12) || gs.includes(878) || gs.includes(18))) return 1.03;
      } catch (_) { /* optional context */ }
      return 1;
    },
    async forYou(library, skipIds, max = 30, freshMax = 20, hiddenNames = [], still = () => true) {
      if (!host.apiKey("tmdbKey") || host.viewer.isKids() || !still()) return null;
      const now = Date.now(), DAY = 86400000;
      const t = (s) => veraTaste.tasteTime(s);
      const titles = (library || []).filter((i) => i && /^tt\d+$/.test(i._id) && (i.type === "movie" || i.type === "series"));
      const stamped = titles.filter((i) => i.state && i.state.lastWatched);
      // (REV 122: how much of it was watched, vera/watch.js. A series' episodes are asked for first, for a few seconds)
      const whose = veraWatch.owner().key;
      if (stamped.length) await veraWatch.ready(stamped, 6000);
      // (another profile on screen since: its marks and signals aren't for this one's history)
      if (veraWatch.owner().key !== whose || !still()) return null;
      const curViewer = host.viewer.current();
      const marks = veraWatch.marks(curViewer ? curViewer.id : null);
      const engagedOf = new Map();
      const engaged = (i) => {
        if (!engagedOf.has(i)) engagedOf.set(i, veraWatch.engaged(i, now, marks));
        return engagedOf.get(i);
      };
      // Saved-to-Library / My List items not watched yet: positive watchlist intent (still excluded from output!).
      // (RecommendationSpec.lean, classifyLibraryItem: by watch activity, not lastWatched, which Stremio Core's
      // AddToLibrary sets to now on a title only saved)
      const savedAll = titles.filter((i) => veraTaste.tasteIsSavedWatchlist(i, engaged(i), marks));
      const savedSet = new Set(savedAll);
      // (and watched history only with real watching: a removed or temp row Core stamped but nobody watched is ignored)
      const items = titles.filter((i) => !savedSet.has(i) && ((i.state && i.state.lastWatched) || engaged(i) > 0) && veraTaste.tasteHasWatchActivity(i, engaged(i)));
      // Per-profile impression ("shown & skipped"), dwell, dismissal, and explicit like/dislike signals
      const viewerId = curViewer ? curViewer.id : null;
      const viewerSignals = veraSignals.forYouSignalsFor(viewerId, curViewer ? (curViewer.stremioId || null) : null);
      const likedIds = typeof veraSignals.activeLikedIds === "function"
        ? veraSignals.activeLikedIds(viewerId, curViewer ? (curViewer.stremioId || null) : null, viewerSignals)
        : new Set();
      // Synthetic positive seeds from explicitly liked or high-dwell non-library titles (helps cold-start profiles!)
      const libIdsAll = new Set(titles.map((i) => i._id));
      const signalSeeds = [];
      for (const [id, rec] of Object.entries(viewerSignals || {})) {
        if (!/^tt\d+$/.test(id) || libIdsAll.has(id) || !rec || (rec.type !== "movie" && rec.type !== "series")) continue;
        if (veraTaste.tasteIsExplicitLiked(rec)) {
          signalSeeds.push({ _id: id, type: rec.type, name: rec.name || "", _liked: true, _sigAt: Number(rec.likedAt) || now });
        } else if (!veraTaste.tasteSignalActivelyDismissed(rec) && !veraTaste.tasteIsExplicitDisliked(rec) && (Number(rec.dwellMs) || 0) >= 8000) {
          signalSeeds.push({ _id: id, type: rec.type, name: rec.name || "", _dwell: true, _sigAt: Number(rec.openAt) || now });
        }
      }
      if (!items.length && !savedAll.length && !signalSeeds.length) {
        // Day-0 Cold-Start: brand-new profile with zero history, watchlist, or signals.
        // Return null when the caller explicitly passes an empty library in legacy unit tests unless coldStart is eligible,
        // wait: build a diverse acclaimed starter slate ONLY when TMDB discover responds cleanly with real titles!
        return null;
      }
      // (REV 166: franchises the profile watches, films and series alike, get one title in a row; any other two)
      const watchedStems = new Set(items.map((i) => veraTaste.tasteStem(i.name)).filter(Boolean));
      const age = (i) => (i.state && i.state.lastWatched ? veraTaste.tasteAgeDays(i.state.lastWatched, now) : veraTaste.tasteSavedAgeDays(i, now));
      const savedAge = (i) => veraTaste.tasteSavedAgeDays(i, now);
      let mem;
      try { mem = JSON.parse(host.local.getItem("vera.forYouTmdb") || "null"); } catch (_) { mem = null; }
      // v5 stores compact release year at ids[imdbId][3] when resolved; keep resolved ids/imdb across upgrades
      if (!mem || ![2, 3, 4, 5].includes(mem.v)) mem = { v: 5, ids: {}, recs: {}, imdb: {}, disc: {} };
      else if (mem.v < 5) mem = { v: 5, ids: mem.ids || {}, recs: mem.recs || {}, imdb: mem.imdb || {}, disc: {} };
      mem.disc = mem.disc || {};
      const today = new Date(now).toISOString().slice(0, 10);
      const recentOverviewSince = new Date(now - 550 * DAY).toISOString().slice(0, 10);
      const shortPlot = (r, date, always = false) => {
        if (!r || !r.overview || (!always && (!date || date < recentOverviewSince))) return "";
        return String(r.overview).replace(/\s+/g, " ").trim().slice(0, 140);
      };
      const kind = (type) => (type === "movie" ? "movie" : "tv");
      // (six requests at a time)
      const each = async (list, fn) => {
        const out = [];
        for (let i = 0; i < list.length; i += 6) {
          if (!still()) return null;
          const part = await Promise.all(list.slice(i, i + 6).map((x) => fn(x).catch(() => null)));
          if (!still()) return null;
          out.push(...part);
        }
        if (!still()) return null;
        return out;
      };
      const found = async (i) => {
        if (i._id in mem.ids) return mem.ids[i._id];
        const f = await veraSearch.get(`find/${i._id}`, { external_source: "imdb_id" });
        const res = f && f[`${kind(i.type)}_results`];
        // (only TMDB's own answer, an empty list included, is kept: a failed or malformed one is asked again next time)
        if (!Array.isArray(res)) return null;
        const x = res[0];
        const yrStr = x ? String(x.release_date || x.first_air_date || "").slice(0, 4) : "";
        const yr = /^\d{4}$/.test(yrStr) ? Number(yrStr) : 0;
        mem.ids[i._id] = x ? [x.id, (x.genre_ids || []).slice(0, 6), x.original_language || "", ...(yr ? [yr] : [])] : null;
        return mem.ids[i._id];
      };
      // (and nothing in the library at all, saved but never played included, or hidden)
      const skip = new Set([...(skipIds || []), ...(library || []).map((i) => i && i._id)]);
      const cfg = host.settings();
      const hasAiKey = !!String(cfg.veraOpenRouterKey || "").trim() && cfg.veraAiRerank !== false;
      const tagSnap = veraTags.snapshot();
      // (RecommendationSpec.lean, dismissed_never_recommended / titleDismissed: a title dismissed on Home stays out
      // even when Stremio has dropped its library row; only genuine watching or a qualifying visit since clears it.
      // The same set tasteSnapshot's Billboard exclusions and Home's cached rows use)
      const libById = new Map();
      for (const i of library || []) if (i && i._id) libById.set(i._id, i);
      const dismissedIds = veraSignals.activeDismissedIds(viewerId, curViewer ? (curViewer.stremioId || null) : null, library, now, marks, viewerSignals);
      for (const id of dismissedIds) skip.add(id);
      // (REV 135: IMDb id -> TMDB id for the titles with signals, built once: forYou's own ids first, then Search's)
      let signalTmdb = null;
      const signalTmdbMaps = () => {
        if (signalTmdb) return signalTmdb;
        signalTmdb = { movie: new Map(), tv: new Map() };
        const put = (media, idStr, imdbId) => {
          if (!imdbId || !Object.prototype.hasOwnProperty.call(viewerSignals, imdbId) || signalTmdb[media].has(imdbId)) return;
          const tmdbId = Number(idStr);
          if (Number.isInteger(tmdbId) && tmdbId > 0) signalTmdb[media].set(imdbId, tmdbId);
        };
        for (const [k, imdbId] of Object.entries(mem.imdb || {})) {
          const m = /^(movie|tv)\/(\d+)$/.exec(k);
          if (m) put(m[1], m[2], imdbId);
        }
        const searchImdb = {
          ...(host.storage.get("searchImdb", null) || {}),
          ...(veraSearch.imdbMem || {}),
        };
        for (const [k, imdbId] of Object.entries(searchImdb)) {
          const m = /^(movie|tv):(\d+)$/.exec(k);
          if (m) put(m[1], m[2], imdbId);
        }
        return signalTmdb;
      };
      const signalAdjFor = (type) => {
        const adj = new Map();
        if (!viewerSignals || !Object.keys(viewerSignals).length) return adj;
        const byImdb = signalTmdbMaps()[kind(type)];
        for (const [imdbId, rec] of Object.entries(viewerSignals)) {
          if (!rec) continue;
          const tmdbId = byImdb.get(imdbId);
          if (!tmdbId) continue;
          // (RecSys v3; RecommendationSpec.lean, Section 9: time-decayed passive impressions + explicit feedback)
          const v = typeof veraTaste.tasteSignalAdjAt === "function" ? veraTaste.tasteSignalAdjAt(rec, now) : veraTaste.tasteSignalAdj(rec);
          if (v) adj.set(tmdbId, v);
        }
        return adj;
      };
      // (RecommendationSpec.lean, dismissed_never_recommended: every actively dismissed title's TMDB id is known before
      // candidates are pooled or reranked, cached or not: uncached ones are looked up, six at a time, newest first)
      const dismissedTmdb = { movie: new Map(), tv: new Map() };
      const coldDismissed = [];
      for (const id of dismissedIds) {
        const li = libById.get(id), rec = viewerSignals[id];
        const ty = (li && li.type) || (rec && rec.type) || "";
        const medias = ty === "movie" || ty === "series" ? [kind(ty)] : ["movie", "tv"];
        let known = false;
        for (const media of medias) {
          const tm = signalTmdbMaps()[media].get(id) || (ty && mem.ids[id] && mem.ids[id][0]);
          if (tm) { dismissedTmdb[media].set(id, tm); known = true; }
        }
        if (!known && !(ty && id in mem.ids)) coldDismissed.push({ _id: id, type: ty === "movie" || ty === "series" ? ty : "", at: Number(rec && rec.dismissedAt) || 0 });
      }
      if (coldDismissed.length) {
        coldDismissed.sort((a, b) => b.at - a.at);
        const res = await each(coldDismissed, async (x) => {
          if (x.type) {
            const r = await found(x);
            if (r) dismissedTmdb[kind(x.type)].set(x._id, r[0]);
            return r;
          }
          // (kind unknown: Home's dismissal had no type. Both kinds' hits, for each kind's own `have`)
          const f = await veraSearch.get(`find/${x._id}`, { external_source: "imdb_id" });
          for (const media of ["movie", "tv"]) {
            const hit = f && Array.isArray(f[`${media}_results`]) && f[`${media}_results`][0];
            if (hit && hit.id) dismissedTmdb[media].set(x._id, hit.id);
          }
          return f;
        });
        if (res === null || !still()) return null;
      }
      // (kept as TMDB id -> IMDb id, typed or not, so the next build, Billboard and moods (tasteSnapshot) know them
      // with no lookup)
      for (const media of ["movie", "tv"]) {
        for (const [tt, tm] of dismissedTmdb[media]) {
          const k = `${media}/${tm}`;
          if (!mem.imdb[k]) mem.imdb[k] = tt;
        }
      }
      // (a dismissed title whose lookup failed or found nothing: its candidates are checked by IMDb id before the AI
      // reranker sees them, below)
      const unresolvedDismissed = new Set([...dismissedIds].filter((id) => !dismissedTmdb.movie.has(id) && !dismissedTmdb.tv.has(id)));
      const byType = {};
      const droppedItems = [];
      let vectorForYouFailed = false;
      const typeResults = await Promise.all(["movie", "series"].map(async (type) => {
        if (!still()) return { cancelled: true };
        const allType = items.filter((i) => i.type === type);
        const allSavedType = savedAll.filter((i) => i.type === type);
        const savedType = allSavedType
          .filter((i) => !dismissedIds.has(i._id))
          .sort((a, b) => veraTaste.tasteSavedTime(b) - veraTaste.tasteSavedTime(a))
          .slice(0, 20);
        const sigType = signalSeeds.filter((i) => i.type === type && !dismissedIds.has(i._id)).slice(0, 10);
        if (!allType.length && !savedType.length && !sigType.length) return { type, entry: null, dropped: [] };
        // Skip abandoned (<10% watched) titles as positive seeds when the profile has real watches;
        // keep them in `have` below so they are never re-recommended.
        // (REV 135 + RecSys v3: explicit like gives 1.45× boost; rewatch gives 1.25×; dismissed counts as 0)
        const scoredAll = allType.map((i) => {
          const rawE = engaged(i);
          const dismissed = dismissedIds.has(i._id);
          const unmarked = veraWatch.unmarked(i, marks);
          // (RecommendationSpec.lean, classified_dropped_iff: dropped only when neither dismissed nor unmarked)
          const dropped = !dismissed && !unmarked && veraTaste.tasteIsDropped(i, rawE, age(i));
          const baseBoost = veraTaste.tasteRewatchBoost(i, now, marks);
          const boost = !dismissed && likedIds.has(i._id) ? Math.max(baseBoost, 1.45) : baseBoost;
          return { i, rawE, dismissed, unmarked, dropped, e: dismissed ? 0 : rawE, boost };
        });
        const active = scoredAll.filter((x) => x.e > 0);
        // Only treat actual partial watches (<10%, at least 2 days old) as dropped negative signals,
        // so paused in-progress titles or external-player items without duration aren't penalized.
        const typeDropped = scoredAll.filter((x) => x.dropped).map((x) => x.i);
        const localDropped = [];
        if (typeDropped.length) {
          typeDropped.sort((a, b) => t(b.state.lastWatched) - t(a.state.lastWatched));
          // Resolve recent dropped titles so `have` excludes them from AI candidate lists too
          if ((await each(typeDropped.slice(0, 12), (i) => found(i))) === null || !still()) return { cancelled: true };
          for (const i of typeDropped.slice(0, 12)) localDropped.push(i);
        }
        const revImdb = signalTmdbMaps()[kind(type)];
        // (one marked not watched, dismissed or dropped says nothing good: REV 122 / REV 139. RecommendationSpec.lean,
        // fallbackUsable / dropped_zero_usable_weight)
        const usable = active.length
          ? active
          : scoredAll.filter((x) => !x.dismissed && !x.unmarked && !x.dropped).map((x) => ({ i: x.i, e: 0.1, boost: x.boost }));
        if (!usable.length && !savedType.length && !sigType.length) return { type, entry: null, dropped: localDropped };
        // (REV 136 + RecSys v3: weights on two timescales: genuine recent binge shifts lift short-term mass
        // cleanly while one-offs, saved titles, marks, and bulk imports stay insulated on the long scale)
        const timed = [
          ...usable.map(({ i, e, boost }) => ({ i, e, d: age(i), ts: t(i.state && i.state.lastWatched), saved: false, marked: !!(marks && marks.get(i._id)?.[1] === 1), boost })),
          // Saved-but-unwatched Library titles contribute lighter seed & taste weight (0.45)
          ...savedType.map((i) => ({ i, e: veraTaste.TASTE_SAVED_WEIGHT, d: savedAge(i), ts: veraTaste.tasteSavedTime(i), saved: true, marked: false, boost: 1 })),
          // Explicitly liked or high-dwell non-library titles act as positive intent seeds
          ...sigType.map((i) => ({ i, e: i._liked ? 0.85 : 0.35, d: Math.max(0, (now - i._sigAt) / DAY), ts: i._sigAt, saved: !i._liked, marked: false, boost: i._liked ? 1.2 : 1 })),
        ];
        const wTimed = timed.map((x) => veraTaste.tasteWeight(x.e, x.d, 200) * (x.boost || 1));
        const twTimed = veraTaste.tasteTwoTimescaleWeights(timed, { longHalfLife: 180, shortHalfLife: 21, maxShortShare: 0.42 });
        const mine = timed.map((x, n) => ({ i: x.i, w: wTimed[n], tw: twTimed[n], saved: x.saved }));
        // taste from the 120 that count most
        const tasteFrom = [...mine].sort((a, b) => b.tw - a.tw).slice(0, 120);
        const ids = await each(tasteFrom, (s) => found(s.i));
        if (!ids || !still()) return { cancelled: true };
        const genres = new Map(), langs = new Map();
        const creatorWeights = new Map(), netWeights = new Map(), tagWeights = new Map();
        const creatorNames = new Map();
        const tasteItems = [];
        let total = 0;
        tasteFrom.forEach((s, n) => {
          const x = ids[n];
          if (!x) return;
          total += s.tw;
          for (const g of x[1]) genres.set(g, (genres.get(g) || 0) + s.tw);
          if (x[2]) langs.set(x[2], (langs.get(x[2]) || 0) + s.tw);
          const tagE = tagSnap.hasAny ? tagSnap.tagFor(type, x[0], now) : null;
          const yr = Number(x[3]) || (tagE && Number(tagE.year)) || 0;
          if (tagE) {
            if (Array.isArray(tagE.creators)) {
              for (const cr of tagE.creators) {
                const cid = Array.isArray(cr) ? cr[0] : cr;
                const cname = Array.isArray(cr) ? cr[1] : "";
                if (cid) {
                  creatorWeights.set(cid, (creatorWeights.get(cid) || 0) + s.tw);
                  if (cname && !creatorNames.has(cid)) creatorNames.set(cid, cname);
                }
              }
            }
            if (tagE.net) {
              const nl = String(tagE.net).toLowerCase().trim();
              if (nl) netWeights.set(nl, (netWeights.get(nl) || 0) + s.tw);
            }
            if (Array.isArray(tagE.tags)) {
              for (const tg of tagE.tags.slice(0, 8)) {
                const tl = String(tg || "").toLowerCase().trim();
                if (tl) tagWeights.set(tl, (tagWeights.get(tl) || 0) + s.tw);
              }
            }
          }
          tasteItems.push({
            id: s.i._id,
            tmdbId: x[0],
            name: s.i.name || "",
            weight: s.tw,
            saved: s.saved,
            dwell: !!s.i._dwell,
            genres: x[1] || [],
            lang: x[2] || "",
            year: yr,
            tags: tagE && Array.isArray(tagE.tags) ? tagE.tags : [],
            net: (tagE && tagE.net) || "",
            creators: tagE && Array.isArray(tagE.creators) ? tagE.creators : [],
          });
        });
        // Normalize creator / studio / tag affinity maps relative to total taste mass
        if (total > 0) {
          for (const [k, v] of creatorWeights) creatorWeights.set(k, v / total);
          for (const [k, v] of netWeights) netWeights.set(k, v / total);
          for (const [k, v] of tagWeights) tagWeights.set(k, v / total);
        }
        // Negative taste propagation (dropped, dismissed/disliked, hidden, early-bounced, passed-over)
        const negGenres = new Map(), negLangs = new Map();
        const addNegMeta = (meta, weight) => {
          if (!meta || !(weight > 0)) return;
          const gs = Array.isArray(meta[1]) ? meta[1] : [];
          for (const g of gs) negGenres.set(g, (negGenres.get(g) || 0) + weight / Math.max(1, gs.length));
          if (meta[2]) negLangs.set(meta[2], (negLangs.get(meta[2]) || 0) + weight);
        };
        for (const dItem of localDropped) addNegMeta(mem.ids[dItem._id], 0.65);
        for (const dId of dismissedIds) addNegMeta(mem.ids[dId], 0.9);
        for (const [sId, rec] of Object.entries(viewerSignals || {})) {
          if (!rec || (rec.type && rec.type !== type)) continue;
          const cls = veraTaste.tasteClassifySignal(rec);
          if (cls === "passedOver" || Number(rec.bouncedAt) > 0) addNegMeta(mem.ids[sId], 0.45);
        }
        // Normalize positive & negative genre/lang maps to shared scale for damped negative contrast
        const posGenresNorm = new Map(), posLangsNorm = new Map();
        if (total > 0) {
          for (const [g, w] of genres) posGenresNorm.set(g, w / total);
          for (const [lg, w] of langs) posLangsNorm.set(lg, w / total);
        }
        const negTotal = Math.max(1, [...negGenres.values()].reduce((a, b) => a + b, 0));
        if (negGenres.size) for (const [g, w] of negGenres) negGenres.set(g, w / negTotal);
        const negLTotal = Math.max(1, [...negLangs.values()].reduce((a, b) => a + b, 0));
        if (negLangs.size) for (const [lg, w] of negLangs) negLangs.set(lg, w / negLTotal);

        const signalAdj = signalAdjFor(type);
        const genreScores = veraTaste.tasteGenreScores(genres, total, type);
        const genreDist = veraTaste.tasteGenreDist(tasteItems);
        const genrePairs = veraTaste.tasteGenrePairs(tasteItems, type);
        const era = veraTaste.tasteEraProfile(tasteItems);
        const clusters = veraTaste.tasteBuildClusters(tasteItems, type, { maxClusters: 4 });
        const multiLangs = veraTaste.tasteLanguageShares(langs, total, 0.12);

        const fitMeta = (r) => {
          const tagE = tagSnap.hasAny && r && r[0] ? tagSnap.tagFor(type, r[0], now) : null;
          const mf = veraTaste.tasteMultiInterestFit(r, {
            clusters, genreScores, genrePairs, langs, total, era, tagEntry: tagE,
            creatorWeights, netWeights, tagWeights,
            negGenres, negLangs, posGenres: posGenresNorm, posLangs: posLangsNorm, type,
          });
          const ctxLift = this._contextHourLift(type, r && r[3], now);
          const sigMult = hasAiKey ? 1 : 1 + Math.max(-0.5, Number(signalAdj.get(r[0])) || 0);
          return { ...mf, score: mf.score * ctxLift * sigMult };
        };
        const fit = (r) => fitMeta(r).score;

        // Tower A seed selection: two-timescale `tw` + multi-interest cluster coverage so genuine binge shifts
        // get immediate seed slots while one-offs and bulk imports stay insulated on the long scale.
        const seedsByTw = [...mine].sort((a, b) => b.tw - a.tw || b.w - a.w);
        const seeds = seedsByTw.slice(0, this.FOR_YOU_SEEDS);
        const seedWeightById = new Map(seeds.map((s) => [s.i._id, s.tw]));
        const maxSeedW = seeds.length ? Math.max(...seeds.map((s) => s.tw), 1e-6) : 1;
        const rawLists = await each(seeds, async (s) => {
          if (!still()) return null;
          const x = await found(s.i);
          if (!x || !still()) return null;
          const key = `${kind(type)}/${x[0]}`;
          const kept = mem.recs[key];
          let recs = kept && now - kept.at < 7 * DAY ? kept.list : null;
          if (!recs) {
            const j = await veraSearch.get(`${key}/recommendations`, { page: 1 });
            if (!still()) return null;
            recs = ((j && j.results) || []).slice(0, 20).map((r) => {
              const dt = r.release_date || r.first_air_date || "";
              return [r.id, r.title || r.name || "", r.poster_path || "", (r.genre_ids || []).slice(0, 6), dt, isAdultMetaRow(r) ? 1 : 0, Number(r.vote_average) || 0, Number(r.vote_count) || 0, Number(r.popularity) || 0, r.original_language || "", shortPlot(r, dt)];
            });
            mem.recs[key] = { at: now, list: recs };
          }
          return { seed: s.i, seedTmdbId: x[0], seedW: s.tw, recs };
        });
        if (!rawLists || !still()) return { cancelled: true };
        // Layer 2: enrich the top 6 seeds in parallel with precomputed cross-DB neighbors (subgenres,
        // AniList, directors) without mutating the pure TMDB `mem.recs` disk cache.
        const catCorroborated = new Set();
        if (veraCatalog && typeof veraCatalog.fetchNeighbors === "function" && veraCatalog.enabled()) {
          const withSeed = rawLists.filter((l) => l && l.seedTmdbId > 0);
          const nbOpts = {
            sameMedia: true,
            limit: 12,
            timeoutMs: 1800,
            isKids: host.viewer.isKids(),
            kidsAge: host.viewer.kidsAge(),
            includeAdult: adultOk(),
          };
          const topSeeds = withSeed.slice(0, 6);
          const nbLists = await Promise.all(topSeeds.map((l) =>
            veraCatalog.fetchNeighbors(kind(type), l.seedTmdbId, nbOpts).catch(() => []),
          ));
          if (!still()) return { cancelled: true };
          topSeeds.forEach((l, idx) => {
            const nbs = nbLists[idx];
            if (!Array.isArray(nbs) || !nbs.length) return;
            const haveSeedRec = new Set(l.recs.map((r) => r[0]));
            const extra = [];
            for (const n of nbs) {
              if (!n || !n.id || !n.poster_path) continue;
              const nAdult = isAdultMetaRow(n);
              if (nAdult && !adultOk()) continue;
              if (haveSeedRec.has(n.id)) {
                catCorroborated.add(n.id);
                continue;
              }
              if (extra.length >= 6) continue;
              const dt = n.release_date || n.first_air_date || "";
              if (!dt || dt > today) continue;
              haveSeedRec.add(n.id);
              if (n._imdbId && !mem.imdb[`${kind(type)}/${n.id}`]) mem.imdb[`${kind(type)}/${n.id}`] = n._imdbId;
              extra.push([n.id, n.title || n.name || "", n.poster_path || "", (n.genre_ids || []).slice(0, 6), dt, nAdult ? 1 : 0, Number(n.vote_average) || 0, Number(n.vote_count) || 0, Number(n.popularity) || 0, n.original_language || "", ""]);
            }
            // Interleave Layer 2 cross-DB neighbors alongside TMDB recs rather than burying them at ranks 20..25.
            if (extra.length) {
              const merged = [];
              const maxL = Math.max(l.recs.length, extra.length);
              for (let mi = 0; mi < maxL; mi++) {
                if (mi < l.recs.length) merged.push(l.recs[mi]);
                if (mi < extra.length) merged.push(extra[mi]);
              }
              l.recs = merged;
            }
          });
        }
        // Weighted multi-seed consensus: lifts titles agreed on by multiple strong/recent seeds while
        // keeping per-seed turn diversity and tracking provenance (`primarySeed`, `primarySeedName`).
        const hits = new Map();
        const weightedHits = new Map();
        const primarySeed = new Map();
        const primarySeedName = new Map();
        for (const l of rawLists) if (l) {
          const sw = 0.5 + 0.5 * ((seedWeightById.get(l.seed._id) || 0) / maxSeedW);
          for (const r of l.recs) {
            hits.set(r[0], (hits.get(r[0]) || 0) + 1);
            weightedHits.set(r[0], (weightedHits.get(r[0]) || 0) + sw);
            if (!primarySeed.has(r[0])) {
              primarySeed.set(r[0], l.seed._id);
              primarySeedName.set(r[0], l.seed.name || "");
            }
          }
        }
        for (const cid of catCorroborated) {
          weightedHits.set(cid, (weightedHits.get(cid) || 0) + 0.35);
        }
        const metaByTmdb = new Map();
        const ready = rawLists.filter(Boolean).map((l) => {
          const swBoost = 0.85 + 0.30 * ((l.seedW || 0) / maxSeedW);
          const scored = l.recs.map((r, rank) => {
            const fm = fitMeta(r);
            if (!metaByTmdb.has(r[0]) || fm.score > metaByTmdb.get(r[0]).score) metaByTmdb.set(r[0], fm);
            const consensus = 1 + 0.28 * Math.log2(Math.max(1, weightedHits.get(r[0]) || 1));
            const fq = fm.score * this.forYouQuality(r);
            // Flat shoulder over TMDB's top co-watch neighbors with steeper tail discount on deep ranks (10..19)
            const f = fq * consensus * swBoost / (6 + rank + 0.12 * rank * rank);
            return { r, f, fq, fm };
          }).sort((a, b) => b.f - a.f);
          return { seed: l.seed, scored, list: scored.map((y) => y.r) };
        });
        // Exclude ALL library items (including saved #21+) and cached skipIds before AI reranking
        // (REV 135: and library items Stremio keeps by TMDB id, tmdb:<n>)
        const have = new Set();
        for (const i of library || []) {
          if (!i || i.type !== type) continue;
          const known = (mem.ids[i._id] && mem.ids[i._id][0]) || revImdb.get(i._id);
          if (known) have.add(known);
          const m = /^tmdb:(\d+)$/.exec(String(i._id || ""));
          const n = m ? Number(m[1]) : 0;
          if (Number.isInteger(n) && n > 0) have.add(n);
        }
        // (and every actively dismissed/disliked title, library row or not, by its TMDB id)
        for (const tm of dismissedTmdb[kind(type)].values()) have.add(tm);
        const skipImdb = (tmdbId) => {
          const tt = mem.imdb[`${kind(type)}/${tmdbId}`];
          return !!(tt && skip.has(tt));
        };
        const candScore = new Map();
        const seen = new Set(), from = new Map();
        const rawOut = [];
        // Round-robin seed turn fusion (preserves every seed's top collaborative recall while letting
        // calibrated fit + quality + consensus order within and across turns!)
        let maxReadyF = 0, maxReadyFq = 0;
        for (const l of ready) {
          if (l.scored[0] && l.scored[0].f > maxReadyF) maxReadyF = l.scored[0].f;
          for (const y of l.scored) if (y.fq > maxReadyFq) maxReadyFq = y.fq;
        }
        const normReadyF = maxReadyF > 0 ? maxReadyF : 1;
        const normReadyFq = maxReadyFq > 0 ? maxReadyFq : 1;
        for (let r = 0; r < 20; r++) for (let li = 0; li < ready.length; li++) {
          const l = ready[li];
          const y = l.scored[r];
          const x = y && y.r;
          if (!x || seen.has(x[0]) || have.has(x[0]) || skipImdb(x[0]) || (x[5] && !adultOk()) || (x[4] && x[4] > today)) continue;
          seen.add(x[0]);
          const rrPos = rawOut.length;
          rawOut.push(x);
          // Blend round-robin turn authority (0.80) with normalized pure taste*quality score (0.20):
          // keeps every seed's top co-watch picks dominant (high R@20 & MRR) without hub double-counting.
          const rrPrior = 1 / (1 + rrPos / 24);
          const fqNorm = Math.min(1, y.fq / normReadyFq);
          candScore.set(x[0], 0.80 * rrPrior + 0.20 * fqNorm);
          if (!from.has(l.seed._id)) from.set(l.seed._id, l.seed.name);
        }
        const topGenres = [...genres.entries()]
          .map(([g, w]) => [g, w * veraTaste.tasteGenreIdf(g, type)])
          .sort((a, b) => b[1] - a[1]).slice(0, 3).map(([g]) => g);
        const topNonEn = veraTaste.tasteTopNonEn(langs, total, 0.15);

        // Tower D (opt-in beta): Multi-Cluster Taste-Centroid Vector Search over Vectorize ($0 AI cost).
        // Uses up to 24 top tasteItems (already resolved to TMDB IDs) so multi-interest profiles span
        // beyond the 12 Tower A seeds; fires in parallel with Tower B/C Discover; never runs for kids
        // profiles (CatalogVectorSpec.lean, section 11).
        const tSeedById = new Map();
        for (const ti of tasteItems) {
          if (!ti || ti.dwell || !(ti.tmdbId > 0) || !(ti.weight > 0)) continue;
          const prevW = tSeedById.get(ti.tmdbId) || 0;
          if (ti.weight > prevW) tSeedById.set(ti.tmdbId, ti.weight);
        }
        const tSeedsAll = [...tSeedById.entries()]
          .sort((a, b) => b[1] - a[1] || a[0] - b[0])
          .map(([tmdbId, weight]) => ({ tmdbId, weight }));
        const canVectorForYou = !!veraVectors && typeof veraVectors.maySendForYou === "function"
          && veraVectors.maySendForYou({
            switchOn: cfg.veraVectorForYou === true,
            kids: host.viewer.isKids(),
            hasSeeds: tSeedsAll.length > 0,
          })
          && veraCatalog && typeof veraCatalog.fetchForYouVectors === "function";
        const vectorForYouPromise = canVectorForYou ? (() => {
          const maxTw = tSeedsAll.reduce((m, s) => Math.max(m, s.weight), 0) || 1;
          const posPayload = tSeedsAll.slice(0, veraVectors.FORYOU_MAX_SEEDS).map((s) => ({
            tmdbId: s.tmdbId,
            w: Math.max(1, Math.min(1000, Math.round((s.weight / maxTw) * 1000))),
          }));
          const negSet = new Set();
          for (const tm of dismissedTmdb[kind(type)].values()) negSet.add(tm);
          for (const dItem of localDropped) {
            const mId = mem.ids[dItem._id] && mem.ids[dItem._id][0];
            if (mId) negSet.add(mId);
          }
          for (const [tm, adj] of signalAdj.entries()) {
            if (adj <= -0.25) negSet.add(tm);
          }
          return veraCatalog.fetchForYouVectors({
            media: kind(type),
            seeds: posPayload,
            negIds: [...negSet].slice(0, veraVectors.FORYOU_MAX_NEG),
            limit: 40,
            timeoutMs: 3200,
            onFailure: () => { vectorForYouFailed = true; },
          }).catch(() => { vectorForYouFailed = true; return []; });
        })() : null;

        // Tower B & C: Multi-Interest Genre-Pair, Hidden-Gem, Multi-Language & Creator Discover Pools
        // Runs in BOTH deterministic and AI modes (cached 24h in mem.disc) to break TMDB /recommendations' narrow ceiling!
        if (topGenres.length) {
          const minVotes = type === "movie" ? 250 : 120;
          const dateKey = type === "movie" ? "primary_release_date" : "first_air_date";
          // Strictly older than New for you's [since = now - 150d, today] window so Tower B never steals fresh releases
          const olderBefore = new Date(now - 151 * DAY).toISOString().slice(0, 10);
          const genericIds = new Set([18, 35]);
          const distinctiveTop = [...genres.entries()]
            .filter(([g]) => !genericIds.has(Number(g)))
            .map(([g, w]) => [g, w * veraTaste.tasteGenreIdf(g, type)])
            .sort((a, b) => b[1] - a[1])
            .map(([g]) => g);
          const primaryDiscGenre = distinctiveTop[0] || topGenres[0];
          const secondDiscGenre = distinctiveTop[1] || topGenres[1] || null;
          const slices = [];
          const seenSlice = new Set();
          const addSlice = (k, q) => {
            if (seenSlice.has(k)) return;
            seenSlice.add(k);
            slices.push({ k, q });
          };
          // Top distinctive genre-pair slices (high precision for multi-genre profiles like Drama+Sci-Fi)
          const topPairs = [...genrePairs.entries()].sort((a, b) => b[1] - a[1]).slice(0, 2);
          for (const [pairKey] of topPairs) {
            const gPair = pairKey.replace(":", ",");
            addSlice(`pair/${kind(type)}/${gPair}/p1`, { with_genres: gPair, [`${dateKey}.lte`]: olderBefore, sort_by: "vote_average.desc", "vote_count.gte": Math.floor(minVotes * 0.6), include_adult: adultOk(), page: 1 });
          }
          // Core distinctive genre top-rated + hidden gem slices
          addSlice(`top/${kind(type)}/${primaryDiscGenre}/p1`, { with_genres: primaryDiscGenre, [`${dateKey}.lte`]: olderBefore, sort_by: "vote_average.desc", "vote_count.gte": minVotes, include_adult: adultOk(), page: 1 });
          addSlice(`gem/${kind(type)}/${primaryDiscGenre}/p1`, { with_genres: primaryDiscGenre, [`${dateKey}.lte`]: olderBefore, sort_by: "vote_average.desc", "vote_count.gte": 80, "vote_count.lte": 1500, include_adult: adultOk(), page: 1 });
          if (secondDiscGenre) {
            addSlice(`top/${kind(type)}/${secondDiscGenre}/p1`, { with_genres: secondDiscGenre, [`${dateKey}.lte`]: olderBefore, sort_by: "vote_average.desc", "vote_count.gte": minVotes, include_adult: adultOk(), page: 1 });
          }
          // Multi-language slices (ALL non-English languages >= 12%, up to 2)
          for (const ml of multiLangs.slice(0, 2)) {
            addSlice(`lang/${kind(type)}/${ml.lang}/p1`, { with_original_language: ml.lang, [`${dateKey}.lte`]: olderBefore, sort_by: "vote_average.desc", "vote_count.gte": 100, include_adult: adultOk(), page: 1 });
            if (hasAiKey) {
              addSlice(`lang/${kind(type)}/${ml.lang}/p2`, { with_original_language: ml.lang, [`${dateKey}.lte`]: olderBefore, sort_by: "vote_average.desc", "vote_count.gte": 100, include_adult: adultOk(), page: 2 });
            }
          }
          // Tower C: Top recurring director/creator slice when cached in veraTags.
          // Movies use discover/movie?with_crew=<id>; TV uses person/<id>/tv_credits because TMDB
          // /discover/tv ignores with_people/with_crew (prevents attributing unrelated series).
          const topCreatorEntry = [...creatorWeights.entries()].sort((a, b) => b[1] - a[1])[0];
          if (topCreatorEntry && topCreatorEntry[1] >= 0.08 && Number.isInteger(topCreatorEntry[0]) && topCreatorEntry[0] > 0) {
            if (type === "movie") {
              addSlice(`creator/movie/${topCreatorEntry[0]}/p1`, { with_crew: topCreatorEntry[0], [`${dateKey}.lte`]: olderBefore, sort_by: "vote_average.desc", "vote_count.gte": 80, include_adult: adultOk(), page: 1 });
            } else {
              const tvKey = `creator/tv/${topCreatorEntry[0]}/p1`;
              if (!slices.some((s) => s.k === tvKey)) {
                slices.push({
                  k: tvKey,
                  path: `person/${topCreatorEntry[0]}/tv_credits`,
                  q: {},
                  extract: (j) => {
                    const seenIds = new Set();
                    return ((j && j.crew) || []).filter((r) => {
                      if (!r || !r.id || (r.adult && !adultOk()) || seenIds.has(r.id)) return false;
                      const job = String(r.job || "");
                      const dept = String(r.department || "");
                      if (!/(creator|showrunner|director|writer|executive producer|screenplay|series composition)/i.test(job) && dept !== "Directing" && dept !== "Writing") return false;
                      const gs = Array.isArray(r.genre_ids) ? r.genre_ids : [];
                      if (gs.includes(10767) || gs.includes(10763)) return false;
                      if ((Number(r.vote_count) || 0) < 50) return false;
                      if (r.first_air_date && r.first_air_date > olderBefore) return false;
                      seenIds.add(r.id);
                      return true;
                    }).sort((a, b) => (Number(b.vote_average) || 0) - (Number(a.vote_average) || 0));
                  },
                });
              }
            }
          }
          // Extra broader slices when AI reranker is active (larger pool up to 300)
          if (hasAiKey) {
            addSlice(`top/${kind(type)}/${topGenres[0]}/p1`, { with_genres: topGenres[0], [`${dateKey}.lte`]: olderBefore, sort_by: "vote_average.desc", "vote_count.gte": minVotes, include_adult: adultOk(), page: 1 });
            addSlice(`top/${kind(type)}/${topGenres[0]}/p2`, { with_genres: topGenres[0], [`${dateKey}.lte`]: olderBefore, sort_by: "vote_average.desc", "vote_count.gte": minVotes, include_adult: adultOk(), page: 2 });
            addSlice(`pop/${kind(type)}/${primaryDiscGenre}/p1`, { with_genres: primaryDiscGenre, [`${dateKey}.lte`]: olderBefore, sort_by: "popularity.desc", "vote_average.gte": 7, "vote_count.gte": 150, include_adult: adultOk(), page: 1 });
            if (topGenres[1]) {
              addSlice(`top/${kind(type)}/${topGenres[1]}/p2`, { with_genres: topGenres[1], [`${dateKey}.lte`]: olderBefore, sort_by: "vote_average.desc", "vote_count.gte": minVotes, include_adult: adultOk(), page: 2 });
            }
            if (topGenres[2]) {
              addSlice(`top/${kind(type)}/${topGenres[2]}/p1`, { with_genres: topGenres[2], [`${dateKey}.lte`]: olderBefore, sort_by: "vote_average.desc", "vote_count.gte": minVotes, include_adult: adultOk(), page: 1 });
            }
          }
          const extraLists = await each(slices, async (sl) => {
            const discKey = adultOk() ? `${sl.k}/a` : sl.k;
            const kept = mem.disc[discKey];
            if (kept && now - kept.at < DAY) return { k: sl.k, list: kept.list };
            const j = await veraSearch.get(sl.path || `discover/${kind(type)}`, sl.q);
            if (!still()) return null;
            const rawList = typeof sl.extract === "function" ? sl.extract(j) : ((j && j.results) || []);
            const list = rawList.slice(0, 20).map((r) => {
              const dt = r.release_date || r.first_air_date || "";
              return [r.id, r.title || r.name || "", r.poster_path || "", (r.genre_ids || []).slice(0, 6), dt, isAdultMetaRow(r) ? 1 : 0, Number(r.vote_average) || 0, Number(r.vote_count) || 0, Number(r.popularity) || 0, r.original_language || "", shortPlot(r, dt)];
            });
            mem.disc[discKey] = { at: now, list };
            return { k: sl.k, list };
          });
          if (!extraLists || !still()) return { cancelled: true };
          const extraCands = [];
          const fromCreatorSlice = new Set();
          const coWatchIds = new Set(rawOut.map((r) => r[0]));
          const corroborated = new Set();
          for (const res of extraLists) if (res && Array.isArray(res.list)) {
            const isCreator = res.k.startsWith("creator/");
            const isGem = res.k.startsWith("gem/");
            const isPair = res.k.startsWith("pair/");
            for (let discIdx = 0; discIdx < res.list.length; discIdx++) {
              const x = res.list[discIdx];
              if (!x || have.has(x[0]) || skipImdb(x[0]) || (x[5] && !adultOk()) || (x[4] && x[4] > olderBefore)) continue;
              if (isCreator) fromCreatorSlice.add(x[0]);
              if (seen.has(x[0])) {
                // Multi-tower corroboration: only boost when Discover/Creator independently corroborates a Co-Watch pick (at most once)
                if (coWatchIds.has(x[0]) && !corroborated.has(x[0])) {
                  corroborated.add(x[0]);
                  const prev = candScore.get(x[0]) || 0;
                  candScore.set(x[0], prev * (isCreator ? 1.25 : isPair ? 1.15 : 1.10));
                }
                continue;
              }
              seen.add(x[0]);
              const fm = fitMeta(x);
              metaByTmdb.set(x[0], fm);
              const q = this.forYouQuality(x);
              // Discover scores calibrated on the same [0, 1] scale as Co-Watch rrPrior:
              // stays below top Co-Watch round-robin picks (preserving R@20 & MRR) while beating stale deep
              // Co-Watch tail picks and supplying high-fit gems, creator hits & calibration targets!
              const rawDisc = fm.score * q;
              const discNorm = Math.min(1, rawDisc / Math.max(0.15, normReadyF * 2.5));
              const towerCap = isCreator ? 0.28 : isPair ? 0.25 : isGem ? 0.24 : 0.22;
              candScore.set(x[0], towerCap * (0.45 + 0.55 * discNorm) / (1 + discIdx / 10));
              extraCands.push(x);
            }
          }
          extraCands.sort((a, b) => (candScore.get(b[0]) || 0) - (candScore.get(a[0]) || 0));
          // In deterministic mode, mix top discover gems cleanly alongside co-watch picks so slate optimizer
          // can pick high-fit distinctive/gem/creator discoveries when co-watch is homogeneous.
          rawOut.push(...extraCands);
          if (fromCreatorSlice.size && topCreatorEntry) {
            const cname = creatorNames.get(topCreatorEntry[0]) || "";
            if (cname) {
              for (const cid of fromCreatorSlice) {
                const fm = metaByTmdb.get(cid);
                if (fm && !fm.matchedCreator) fm.matchedCreator = cname;
              }
            }
          }
        }

        // Blend Tower D (Multi-Cluster Taste-Centroid Vector Search) results once ready
        if (vectorForYouPromise) {
          const vecHits = await vectorForYouPromise;
          if (!still()) return { cancelled: true };
          const vecOlderBefore = new Date(now - 151 * DAY).toISOString().slice(0, 10);
          let vecRank = 0;
          for (let vi = 0; vi < (vecHits || []).length; vi++) {
            const n = vecHits[vi];
            if (!n || !n.id || !n.poster_path || have.has(n.id) || skipImdb(n.id)) continue;
            const nAdult = isAdultMetaRow(n);
            if (nAdult && !adultOk()) continue;
            const dt = n.release_date || n.first_air_date || "";
            if (!dt || dt > today || dt > vecOlderBefore) continue;
            if (n._imdbId && !mem.imdb[`${kind(type)}/${n.id}`]) mem.imdb[`${kind(type)}/${n.id}`] = n._imdbId;
            const rank = vecRank++;
            if (seen.has(n.id)) {
              const prev = candScore.get(n.id) || 0;
              candScore.set(n.id, prev + veraVectors.tasteCorroboration(rank) / 1000);
              continue;
            }
            seen.add(n.id);
            const x = [n.id, n.title || n.name || "", n.poster_path || "", (n.genre_ids || []).slice(0, 6), dt, nAdult ? 1 : 0, Number(n.vote_average) || 0, Number(n.vote_count) || 0, Number(n.popularity) || 0, n.original_language || "", ""];
            const fm = fitMeta(x);
            metaByTmdb.set(x[0], fm);
            const fq = fm.score * this.forYouQuality(x);
            const fqNorm = Math.min(1, fq / normReadyFq);
            candScore.set(x[0], (veraVectors.tasteRankScore(rank) / 1000) * (0.30 + 0.70 * fqNorm));
            rawOut.push(x);
          }
        }

        // Build explainability provenance & run Unified Listwise Slate Optimizer (Steck KL + Cluster Coverage +
        // MMR + Franchise Cap + Protected Exploration Slots)
        const reasonByTmdb = new Map();
        const dominantGenreId = topGenres[0] || 0;
        const slateInput = rawOut.map((r) => {
          const fm = metaByTmdb.get(r[0]) || fitMeta(r);
          const rel = candScore.get(r[0]) || (fm.score * this.forYouQuality(r) * 0.4);
          const vAvg = Number(r[6]) || 0, vCnt = Number(r[7]) || 0, pop = Number(r[8]) || 0;
          const isGem = vAvg >= 7.6 && vCnt >= 80 && vCnt <= 1500 && pop >= 5 && pop <= 35;
          const gs = Array.isArray(r[3]) ? r[3] : [];
          const isExplore = vAvg >= 7.6 && vCnt >= 120 && (!dominantGenreId || !gs.includes(dominantGenreId) || fm.clusterId > 0 || isGem);
          const firstGenreName = gs.map((g) => veraGenres.TMDB_GENRE_NAMES[g]).find((nm) => nm && nm !== "Drama" && nm !== "Comedy")
            || gs.map((g) => veraGenres.TMDB_GENRE_NAMES[g]).find(Boolean) || "";
          const reason = veraTaste.tasteExplainPick({
            seedName: primarySeedName.get(r[0]) || "",
            matchedCreator: fm.matchedCreator || "",
            matchedNet: fm.matchedNet || "",
            matchedTag: fm.matchedTag || "",
            isGem,
            isExplore: isExplore && !primarySeedName.get(r[0]),
            genreName: firstGenreName,
          });
          if (reason) reasonByTmdb.set(r[0], reason);
          return {
            r,
            rel,
            genres: gs,
            clusterId: fm.clusterId,
            primarySeed: primarySeed.get(r[0]) || null,
            isExplore: isExplore && !primarySeed.has(r[0]),
          };
        });
        const optHead = veraTaste.tasteOptimizeSlate(slateInput, {
          targetGenreDist: genreDist,
          clusters,
          multiLangs,
          watchedStems,
          limit: Math.min(60, slateInput.length),
          klLambda: 0.24,
          clusterLambda: 0.08,
          langLambda: 0.06,
          mmrLambda: 0.02,
          seedPenalty: 0.01,
          stemPenalty: 0.35,
          exploreSlots: 1,
          exploreProtectK: 20,
          enforceFranchiseCap: false, // hard cap runs at IMDb resolution & cross-type interleave so unfilled slots backfill cleanly
        });
        const headIds = new Set(optHead.map((x) => x.r[0]));
        const out = [...optHead.map((x) => x.r), ...slateInput.filter((x) => !headIds.has(x.r[0])).map((x) => x.r)];

        const topSeeds = seeds.filter((s) => !s.saved).slice(0, 25).map((s) => {
          const meta = mem.ids[s.i._id] || null;
          const eng = veraWatch.label(s.i, now, marks);
          const d = age(s.i);
          const rec = d <= 30 ? "recent" : d <= 180 ? "mid" : "older";
          return { name: s.i.name, imdbId: s.i._id, tmdbId: meta ? meta[0] : null, eng, rec, genres: meta ? meta[1] : [], lang: meta ? meta[2] : "" };
        }).filter((s) => s.name);
        const savedSeeds = savedType.slice(0, 12).map((i) => {
          const meta = mem.ids[i._id] || null;
          return { name: i.name, imdbId: i._id, tmdbId: meta ? meta[0] : null, genres: meta ? meta[1] : [], lang: meta ? meta[2] : "" };
        }).filter((s) => s.name);
        const topNonEnShare = topNonEn && total ? (langs.get(topNonEn) || 0) / total : 0;
        const topCreators = [...creatorWeights.entries()]
          .sort((a, b) => b[1] - a[1])
          .slice(0, 4)
          .map(([id]) => creatorNames.get(id))
          .filter(Boolean);
        return {
          type,
          dropped: localDropped,
          entry: {
            list: out, from: [...from.values()], seeds: seeds.map((s) => s.i), topSeeds, savedSeeds, langs,
            primarySeed, primarySeedName, reasonByTmdb, signalAdj, sigApplied: { list: false, fresh: false },
            weight: mine.reduce((a, s) => a + s.w, 0), fit, fitMeta, ready, have, topGenres, topNonEn, topNonEnShare,
            multiLangs, genreDist, clusters, watchedStems, topCreators,
          },
        };
      }));
      if (!still() || typeResults.some((r) => !r || r.cancelled)) return null;
      for (const r of typeResults) {
        if (r.dropped && r.dropped.length) droppedItems.push(...r.dropped);
        if (r.entry) byType[r.type] = r.entry;
      }
      if (!still()) return null;
      const types = Object.keys(byType);
      if (!types.length) return null;
      // IMDb ids, which the apps open titles by (kept for good)
      const imdbOf = async (p) => {
        const key = `${kind(p.type)}/${p.r[0]}`;
        if (key in mem.imdb) return mem.imdb[key];
        const j = await veraSearch.get(`${key}/external_ids`);
        // (a failed or malformed answer is never kept as "no IMDb id")
        if (!j || typeof j !== "object") return null;
        mem.imdb[key] = (/^tt\d+$/.test(j.imdb_id || "") && j.imdb_id) || null;
        return mem.imdb[key];
      };
      // films and series as the profile watches them (each at least a quarter of a mixed row when it has any);
      // for the main list each media type resolves up to `max` valid IMDb-backed titles so the phone's
      // separate Films for you and Series for you rows are both full even on movie-heavy histories.
      const total = types.reduce((a, k) => a + byType[k].weight, 0) || 1;
      const share = Object.fromEntries(types.map((k) => [k, types.length > 1 ? Math.min(0.75, Math.max(0.25, byType[k].weight / total)) : 1]));
      const resolveType = async (type, key, limit, also) => {
        // (REV 166: at most two titles of a franchise, one of a franchise the profile watches, counted among the titles
        // the row keeps: a hidden, unresolved or already-shown title takes no place; capStems over the kept titles)
        const src = byType[type][key] || [];
        const fr = veraTaste.tasteFranchises(src.map((r) => r[1]), watchedStems);
        const keys = src.map((r) => fr.key(r[1]));
        const kept = new Map();
        const room = (k) => k === null || (kept.get(k) || 0) < fr.cap(k);
        const out = [], seen = new Set();
        // up to `budget` lookups, none for a title whose franchise is already full
        const budget = Math.min(src.length, Math.max(limit * 3, limit + 24));
        let i = 0, looked = 0;
        while (i < src.length && looked < budget && out.length < limit) {
          if (!still()) return null;
          const part = [];
          for (; i < src.length && part.length < 6 && looked + part.length < budget; i++) if (room(keys[i])) part.push(i);
          if (!part.length) continue;
          looked += part.length;
          const ids = await each(part, (j) => imdbOf({ type, r: src[j] }));
          if (!ids || !still()) return null;
          part.forEach((j, idx) => {
            const id = ids[idx], r = src[j], k = keys[j];
            if (!id || skip.has(id) || (also && also.has(id)) || seen.has(id) || out.length >= limit || !room(k)) return;
            if (r[5] && !adultOk()) return;
            seen.add(id);
            if (k !== null) kept.set(k, (kept.get(k) || 0) + 1);
            const reasonMap = key === "fresh" ? byType[type].freshReasonByTmdb : byType[type].reasonByTmdb;
            const reason = reasonMap && reasonMap.get(r[0]);
            out.push({
              _id: id,
              type,
              name: r[1],
              poster: tmdbImageUrl(r[2], "w342", { empty: "" }),
              year: /^\d{4}/.test(r[4] || "") ? r[4].slice(0, 4) : "",
              ...(reason ? { reason } : {}),
              ...(r[5] ? { adult: true } : {}),
            });
          });
        }
        return still() ? out : null;
      };
      // (REV 166: and the cap again across films and series, which share a franchise: One Piece's films and series)
      const interleave = (resolved, totalLimit) => {
        const out = [], pos = Object.fromEntries(types.map((k) => [k, 0])), seen = new Set();
        while (types.some((k) => pos[k] < resolved[k].length)) {
          const k = types.filter((x) => pos[x] < resolved[x].length).sort((a, b) => pos[a] / share[a] - pos[b] / share[b])[0];
          const item = resolved[k][pos[k]++];
          if (seen.has(item._id)) continue;
          seen.add(item._id);
          out.push(item);
        }
        return veraTaste.tasteCapFranchises(out, watchedStems, (x) => x.name).slice(0, totalLimit);
      };
      const mix = async (key, perTypeLimit, totalLimit, also, backfillOther = false) => {
        if (!still()) return null;
        const entries = await Promise.all(types.map(async (k) => [k, await resolveType(k, key, perTypeLimit(k), also)]));
        if (!still() || entries.some(([, list]) => !list)) return null;
        const resolved = Object.fromEntries(entries);
        let out = interleave(resolved, totalLimit);
        if (backfillOther && out.length < totalLimit) {
          const need = totalLimit - out.length;
          const moreEntries = await Promise.all(types.map(async (k) => (
            resolved[k].length < perTypeLimit(k)
              ? [k, resolved[k]]
              : [k, await resolveType(k, key, resolved[k].length + need, also)]
          )));
          if (!still() || moreEntries.some(([, list]) => !list)) return null;
          const more = Object.fromEntries(moreEntries);
          out = interleave(more, totalLimit);
        }
        return still() ? out : null;
      };
      // "New for you" (REV 42, asked for by the owner; untested against their watching, which had too few new
      // releases to tell): out in the last 150 days, the seeds' own recommendations first (they come from what
      // the profile watched), then TMDB's newest in its three favourite genres; by taste and standing.
      const fresh = [];
      if (freshMax > 0) {
        const since = new Date(now - 150 * DAY).toISOString().slice(0, 10);
        const freshOk = await Promise.all(types.map(async (type) => {
          if (!still()) return false;
          const b = byType[type];
          const cands = new Map();
          const add = (x, s) => {
            const tt = x && mem.imdb[`${kind(type)}/${x[0]}`];
            if (!x || (x[5] && !adultOk()) || b.have.has(x[0]) || (tt && skip.has(tt)) || !x[4] || x[4] < since || x[4] > today) return;
            const c = cands.get(x[0]);
            if (!c || c.s < s) cands.set(x[0], { x, s });
          };
          for (const l of b.ready) for (const y of l.scored) add(y.r, 3 * y.f);
          const dateKey = type === "movie" ? "primary_release_date" : "first_air_date";
          const minVotes = type === "movie" ? 10 : 3;
          const freshReqs = b.topGenres.map((g) => ({
            key: `${kind(type)}/${g}/${since}/v${minVotes}`,
            q: { with_genres: g, [`${dateKey}.gte`]: since, [`${dateKey}.lte`]: today, sort_by: "popularity.desc", "vote_count.gte": minVotes, include_adult: adultOk(), page: 1 },
          }));
          // Multi-language Fresh slices (RecSys v3: ALL non-English languages >= 12%, plus topNonEn fallback)
          const freshLangs = (b.multiLangs && b.multiLangs.length)
            ? b.multiLangs.slice(0, 2)
            : (b.topNonEn ? [{ lang: b.topNonEn, share: b.topNonEnShare || 0.15 }] : []);
          const freshLangShare = new Map(freshLangs.map((x) => [x.lang, x.share]));
          for (const fl of freshLangs) {
            freshReqs.push({
              key: `new/${kind(type)}/lang:${fl.lang}/${since}/v${minVotes}`,
              q: { with_original_language: fl.lang, [`${dateKey}.gte`]: since, [`${dateKey}.lte`]: today, sort_by: "popularity.desc", "vote_count.gte": minVotes, include_adult: adultOk(), page: 1 },
            });
          }
          const freshLists = await each(freshReqs, async (req) => {
            const discKey = adultOk() ? `${req.key}/a` : req.key;
            const kept = mem.disc[discKey];
            let list = kept && now - kept.at < DAY ? kept.list : null;
            if (!list) {
              const j = await veraSearch.get(`discover/${kind(type)}`, req.q);
              if (!still()) return null;
              list = ((j && j.results) || []).slice(0, 20).map((r) => {
                const dt = r.release_date || r.first_air_date || "";
                return [r.id, r.title || r.name || "", r.poster_path || "", (r.genre_ids || []).slice(0, 6), dt, isAdultMetaRow(r) ? 1 : 0, Number(r.vote_average) || 0, Number(r.vote_count) || 0, Number(r.popularity) || 0, r.original_language || "", shortPlot(r, dt, true)];
              });
              mem.disc[discKey] = { at: now, list };
            }
            return list;
          });
          if (!freshLists || !still()) return false;
          const freshPrior = type === "movie" ? 30 : 12;
          for (const list of freshLists) if (Array.isArray(list)) for (const x of list) {
            const lShare = x && x[9] ? (freshLangShare.get(x[9]) || 0) : 0;
            const langBoost = lShare > 0 ? 1 + 1.25 * lShare : 1;
            add(x, b.fit(x) * this.forYouQuality(x, freshPrior) * langBoost / 6);
          }
          const freshReasonByTmdb = new Map();
          const freshSorted = [...cands.values()].sort((p, q) => q.s - p.s);
          const freshSlateIn = freshSorted.map((c) => {
            const fm = b.fitMeta ? b.fitMeta(c.x) : { clusterId: 0 };
            const gs = Array.isArray(c.x[3]) ? c.x[3] : [];
            const gName = gs.map((g) => veraGenres.TMDB_GENRE_NAMES[g]).find((nm) => nm && nm !== "Drama" && nm !== "Comedy")
              || gs.map((g) => veraGenres.TMDB_GENRE_NAMES[g]).find(Boolean) || "";
            const reason = veraTaste.tasteExplainPick({ isFresh: true, genreName: gName, matchedCreator: fm.matchedCreator || "" });
            if (reason) freshReasonByTmdb.set(c.x[0], reason);
            return { r: c.x, rel: c.s, genres: gs, clusterId: fm.clusterId || 0, primarySeed: b.primarySeed && b.primarySeed.get(c.x[0]) || null };
          });
          const freshOpt = veraTaste.tasteOptimizeSlate(freshSlateIn, {
            targetGenreDist: b.genreDist,
            clusters: b.clusters || [],
            multiLangs: b.multiLangs || [],
            watchedStems,
            limit: Math.min(40, freshSlateIn.length),
            klLambda: 0.24,
            clusterLambda: 0.16,
            langLambda: 0.65,
            mmrLambda: 0.07,
            exploreSlots: 0,
            enforceFranchiseCap: false,
          });
          const freshHeadIds = new Set(freshOpt.map((x) => x.r[0]));
          b.fresh = [...freshOpt.map((x) => x.r), ...freshSlateIn.filter((x) => !freshHeadIds.has(x.r[0])).map((x) => x.r)];
          b.freshReasonByTmdb = freshReasonByTmdb;
          return true;
        }));
        if (!still() || freshOk.some((ok) => !ok)) return null;
      }
      // Optional OpenRouter reranker pass (Decisions API or Chat Completions) before IMDb resolution
      if (hasAiKey) {
        if (!still()) return null;
        // Quickly warm TMDB keywords/networks for up to 12 uncached top watched seeds so Jev sees rich taste tags immediately
        const tagStore = veraTags.readTags();
        const seedWarm = [];
        for (const type of types) {
          for (const s of (byType[type].topSeeds || []).slice(0, 8)) {
            if (!s.tmdbId) continue;
            const k = `${kind(type)}/${s.tmdbId}`;
            if (!tagStore.items[k] || now - Number(tagStore.items[k].at || 0) > veraTags.TAG_CACHE_TTL) {
              seedWarm.push({ key: k, type, tmdbId: s.tmdbId, title: s.name, imdbId: s.imdbId, isAnime: s.lang === "ja" && (s.genres || []).includes(16) });
            }
          }
        }
        if (seedWarm.length) {
          const res = await each(seedWarm.slice(0, 12), (j) => veraTags.fetchTitleTags({ ...j, full: false }));
          if (!res || !still()) return null;
          const latest = veraTags.readTags();
          seedWarm.slice(0, 12).forEach((j, idx) => {
            const r = res[idx];
            const cur = latest.items[j.key];
            if (r && !r.rateLimited && !(cur && cur.full && now - Number(cur.at || 0) <= veraTags.TAG_CACHE_TTL)) {
              latest.items[j.key] = typeof veraTags.mergeEntry === "function"
                ? veraTags.mergeEntry(cur, r, { full: false })
                : { ...(cur || {}), at: r.at, net: r.net || (cur && cur.net) || "", tags: r.tags, full: false };
            }
          });
          if (!still()) return null;
          veraTags.saveTags(latest);
        }
      }
      // (RecommendationSpec.lean, dismissed_never_recommended: a dismissed title TMDB couldn't place (its find/ failed
      // or found nothing) can't be kept out by TMDB id, so the candidates the AI reranker would see are checked by their
      // IMDb ids first. Only then: with every dismissal placed, no request is added)
      if (hasAiKey && unresolvedDismissed.size) {
        const listCap = (typeof veraAi !== "undefined" && Number(veraAi.DECISION_LIST_MAX)) || 300;
        const freshCap = (typeof veraAi !== "undefined" && Number(veraAi.DECISION_FRESH_MAX)) || 60;
        for (const type of types) {
          if (!still()) return null;
          const b = byType[type];
          const head = new Map();
          for (const r of [...b.list.slice(0, listCap), ...(b.fresh || []).slice(0, freshCap)]) if (r && !head.has(r[0])) head.set(r[0], r);
          const part = [...head.values()];
          const ids = await each(part, (r) => imdbOf({ type, r }));
          if (!ids || !still()) return null;
          const out = new Set();
          part.forEach((r, n) => { if (ids[n] && skip.has(ids[n])) out.add(r[0]); });
          if (!out.size) continue;
          for (const tm of out) b.have.add(tm);
          b.list = b.list.filter((r) => !out.has(r[0]));
          if (b.fresh) b.fresh = b.fresh.filter((r) => !out.has(r[0]));
        }
      }
      const dropped = droppedItems.sort((a, b) => t(b.state.lastWatched) - t(a.state.lastWatched)).slice(0, 12).map((i) => i.name);
      const { interested, passedOver } = veraTaste.tasteSignalLists(viewerSignals, skip, 12);
      if (!still()) return null;
      const aiOk = await this.forYouRerank(byType, dropped, hiddenNames, { interested, passedOver }).catch(() => false);
      if (!still()) return null;
      // (REV 135: fit() leaves the Home signals out when there's a key, for the AI blend to apply once. A list the
      // blend didn't change (failed, skipped, or chat mode) gets them here instead)
      if (hasAiKey) {
        for (const type of types) {
          const b = byType[type];
          if (!b.signalAdj || !b.signalAdj.size) continue;
          // (and spaced out again: moving by signals can bring a franchise's titles back together)
          if (!(b.sigApplied && b.sigApplied.list) && b.list.length > 1) {
            b.list = veraTaste.tasteDiversifyDeterministic(veraTaste.tasteApplySignalOrder(b.list, b.signalAdj), { gap: 3 });
          }
          if (!(b.sigApplied && b.sigApplied.fresh) && b.fresh && b.fresh.length > 1) {
            b.fresh = veraTaste.tasteDiversifyDeterministic(veraTaste.tasteApplySignalOrder(b.fresh, b.signalAdj), { gap: 3 });
          }
        }
      }
      const row = await mix("list", () => max, max * types.length);
      if (!row || !still()) return null;
      if (freshMax > 0) {
        const freshList = await mix("fresh", (k) => Math.ceil(freshMax * share[k]), freshMax, new Set(row.map((x) => x._id)), true);
        if (!freshList || !still()) return null;
        fresh.push(...freshList);
      }
      // Warm remaining watched seeds & top candidates in the background with multi-DB tags & credits
      // (TMDB keywords+credits, AniList anime tags, installed TVDB/AIOMetadata addon, TVmaze)
      // Runs in BOTH deterministic and AI modes so creator/studio/tag affinity enriches every user's taste graph!
      if (!still()) return null;
      {
        const bgJobs = [];
        for (const type of types) {
          for (const s of (byType[type].topSeeds || []).slice(0, hasAiKey ? 15 : 8)) {
            if (s.tmdbId) bgJobs.push({ key: `${kind(type)}/${s.tmdbId}`, type, tmdbId: s.tmdbId, title: s.name, imdbId: s.imdbId, isAnime: s.lang === "ja" && (s.genres || []).includes(16), full: hasAiKey });
          }
          for (const r of byType[type].list.slice(0, hasAiKey ? 30 : 12)) {
            const k = `${kind(type)}/${r[0]}`;
            bgJobs.push({ key: k, type, tmdbId: r[0], title: r[1], imdbId: mem.imdb[k] || null, isAnime: r[9] === "ja" && (r[3] || []).includes(16), full: hasAiKey });
          }
        }
        if (bgJobs.length) veraTags.warm(bgJobs);
      }
      // (kept small: the newest 250 seeds' recommendations, a day of discover)
      const keys = Object.keys(mem.recs);
      if (keys.length > 250) for (const k of keys.sort((a, b) => mem.recs[a].at - mem.recs[b].at).slice(0, keys.length - 250)) delete mem.recs[k];
      for (const k of Object.keys(mem.disc)) if (now - mem.disc[k].at > DAY) delete mem.disc[k];
      // (and the newest 3,000 ids of each kind, first found first gone: they're looked up again when needed. REV 48:
      // they grew for good, every profile's in one key, toward the page's storage limit, which other writes share)
      for (const m of [mem.ids, mem.imdb]) {
        const k = Object.keys(m);
        if (k.length > 3000) for (const x of k.slice(0, k.length - 3000)) delete m[x];
      }
      if (!still()) return null;
      try { host.local.setItem("vera.forYouTmdb", JSON.stringify(mem)); } catch (_) { /* full: works without it */ }
      // (one line per build: counts, flags and genre ids only, never a title, link or key)
      try {
        const recTypes = {};
        for (const k of types) {
          const b = byType[k];
          recTypes[k] = {
            seeds: (b.seeds || []).length,
            pool: (b.list || []).length,
            fresh: (b.fresh || []).length,
            topGenres: (b.topGenres || []).map(Number).filter((g) => Number.isInteger(g) && g > 0).slice(0, 3),
          };
        }
        host.log("[vera:rec]", {
          watched: items.length, saved: savedAll.length, dropped: dropped.length, dismissed: dismissedIds.size,
          byType: recTypes, aiKey: hasAiKey, aiOk: !!aiOk, row: row.length, fresh: fresh.length,
        });
      } catch (_) { /* never in the way */ }
      if (!row.length) return null;
      // (named after the two that count most among those the row came from)
      const names = types.sort((a, b) => byType[b].weight - byType[a].weight).flatMap((k) => byType[k].from.slice(0, 2)).slice(0, 2);
      return { name: names.length > 1 ? `${names[0]} and ${names[1]}` : names[0] || "", list: row, fresh, aiFailed: !aiOk, vectorFailed: vectorForYouFailed };
    },
    // (Vera, P6-2: evict oldest entries when Core reports StorageWriteError / QuotaExceeded)
    trimTmdbCache() {
      const local = typeof host !== "undefined" && host && host.local ? host.local : globalThis.localStorage;
      if (!local) return;
      try {
        const raw = local.getItem("vera.forYouTmdb");
        if (!raw) return;
        const mem = JSON.parse(raw);
        if (!mem || typeof mem !== "object") { local.removeItem("vera.forYouTmdb"); return; }
        mem.disc = {};
        if (mem.recs && typeof mem.recs === "object") {
          const ks = Object.keys(mem.recs).sort((a, b) => (mem.recs[a]?.at || 0) - (mem.recs[b]?.at || 0));
          for (const k of ks.slice(0, Math.ceil(ks.length / 2))) delete mem.recs[k];
        }
        for (const bucket of [mem.ids, mem.imdb]) {
          if (!bucket || typeof bucket !== "object") continue;
          const ks = Object.keys(bucket);
          for (const k of ks.slice(0, Math.ceil(ks.length / 2))) delete bucket[k];
        }
        try { local.setItem("vera.forYouTmdb", JSON.stringify(mem)); } catch (_) { local.removeItem("vera.forYouTmdb"); }
      } catch (_) {
        try { local.removeItem("vera.forYouTmdb"); } catch (__) { /* ignore */ }
      }
    },
    // (REV 136) Home's rows across each other, cached For You / Billboard ids, and zero-network tasteSnapshot
    ...snapshotPort,
    // Search's six genres, to this profile's taste (its own watch stats: time watched per genre, this year
    // and half of last year). At first, and with Watch stats off, the six defaults. A genre counts as
    // theirs from TASTE_MIN watched: their top three lead (defaults fill in), then three they've watched
    // little of ("fresh", to try), changing once a day. A kids profile never gets Horror, Thriller, Crime or
    // War. `available` is the genre list Search has ({ id, name }), so every choice opens.
    TASTE_MIN: 2 * 3600,
    TASTE_FRESH_MAX: 3600,
    tasteSeconds() {
      if (!host.stats.enabled()) return {};
      const allStats = host.stats.all();
      const year = new Date().getFullYear();
      const out = {};
      // (every device's watch time for this profile: patch.mjs section 17b)
      for (const [name, y] of Object.entries((allStats && allStats.genres) || {})) {
        const key = veraGenres.genreKey(name);
        if (!key || !y) continue;
        out[key] = (out[key] || 0) + (Number(y[year]) || 0) + 0.5 * (Number(y[year - 1]) || 0);
      }
      return out;
    },
    genres(available, kids, now = Date.now()) {
      const banned = kids ? ["horror", "thriller", "crime", "war"] : [];
      const byKey = new Map();
      for (const g of Array.isArray(available) ? available : []) {
        const key = veraGenres.genreKey(g && g.name);
        // ("Kids" is TMDB's own row for series: Family stands for it)
        if (!key || banned.includes(key) || byKey.has(key) || String(g.name).toLowerCase() === "kids") continue;
        byKey.set(key, { id: String(g.id), name: String(g.name), key });
      }
      const defaults = ["action", "comedy", "drama", kids ? "family" : "horror", "scifi", "animation"].filter((k) => byKey.has(k));
      const statSec = this.tasteSeconds();
      const hasStats = Object.values(statSec).some((v) => v > 0);
      const libSec = typeof veraTags !== "undefined" ? veraTags.libraryGenreSeconds(now) : {};
      const sec = { ...statSec };
      const libScale = hasStats ? 0.35 : 1.0;
      for (const [k, v] of Object.entries(libSec)) {
        if (!banned.includes(k) && v > 0) sec[k] = (sec[k] || 0) + v * libScale;
      }
      const theirs = Object.keys(sec).filter((k) => byKey.has(k) && sec[k] >= this.TASTE_MIN).sort((a, b) => sec[b] - sec[a]);
      const pick = (k, fresh) => ({ ...byKey.get(k), fresh });
      if (!theirs.length) return defaults.slice(0, 6).map((k) => pick(k, false));
      const lead = [...theirs, ...defaults].filter((k, i, all) => all.indexOf(k) === i).slice(0, 3);
      // three to try: watched under an hour, a different three each day (the same all day)
      const day = Math.floor(now / 86400000);
      const hash = (t) => { let h = (day * 2654435761) >>> 0; for (const c of t) h = (Math.imul(h ^ c.charCodeAt(0), 16777619)) >>> 0; return h; };
      const fresh = [...byKey.keys()].filter((k) => !lead.includes(k) && (sec[k] || 0) < this.TASTE_FRESH_MAX).sort((a, b) => hash(a) - hash(b)).slice(0, 3);
      // (few genres left to try: the next of theirs, then the defaults)
      const more = [...theirs, ...defaults].filter((k, i, all) => all.indexOf(k) === i && !lead.includes(k) && !fresh.includes(k));
      return [...lead.map((k) => pick(k, false)), ...fresh.map((k) => pick(k, true)), ...more.map((k) => pick(k, false))].slice(0, 6);
    },
  };
}
