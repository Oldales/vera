// Vera: Moods (v2): multi-lens built-in & custom Mood state, multi-DB discovery (TMDB lenses + live
// keywords + seed neighborhoods + AniList), fail-closed kids/exclusion gate, Home's pinned Mood rows,
// and double-buffered rolling AI Mood paging. Shared across phone, TV, and desktop (REV 180).
// Internal submodules: moods/catalog.js, moods/sources.js, moods/state.js.
import { resolveHost } from "./host.js";
import { tmdbImageUrl } from "./providers/tmdb-img.js";
import { createAnilistClient } from "./providers/anilist.js";
import { buildBuiltinMoods, MOOD_DESCRIPTION_GRACE_MS } from "./moods/catalog.js";
import { createMoodSources } from "./moods/sources.js";
import { createMoodState } from "./moods/state.js";

export function createMoods(deps = {}) {
  const host = resolveHost(deps.host);
  const veraSearch = deps.search;
  const veraRecs = deps.recs;
  const veraTags = deps.tags;
  const veraAi = deps.ai;
  const veraGenres = deps.genres;
  const veraTaste = deps.taste;
  const veraCatalog = deps.catalog;
  const veraVectors = deps.vectors;
  const anilist = deps.anilist || (veraTags && veraTags.anilist) || createAnilistClient({ host });
  const sources = deps.sources || createMoodSources({ host, search: veraSearch, tags: veraTags, genres: veraGenres, anilist });
  const DESCRIPTION_GRACE_MS = MOOD_DESCRIPTION_GRACE_MS;

  const withDeadline = (promise, deadlineMs, fallback = null) => {
    const rem = Math.max(0, Number(deadlineMs) - Date.now());
    let timer = null;
    return Promise.race([
      Promise.resolve(promise).catch(() => fallback),
      new Promise((resolve) => { timer = setTimeout(() => resolve(fallback), rem); }),
    ]).finally(() => { if (timer) clearTimeout(timer); });
  };

  const stateMethods = createMoodState({
    host, search: veraSearch, recs: veraRecs, ai: veraAi, catalog: veraCatalog, vectors: veraVectors, sources,
  });

  return {
    BUILTIN_MOODS: buildBuiltinMoods(),
    MOOD_ROW_TTL: 6 * 3600e3,
    MOOD_ROW_MAX: 24,
    MOOD_AI_MAX_BUFFERED: 400,
    moodPools: new Map(),
    moodRowsInFlight: new Map(),

    // Description search (vector search over the catalog) setting check; kept here alongside the engine.
    _descriptionSwitch() {
      return host.settings().veraVectorMoods === true && !!veraVectors && !!veraCatalog;
    },

    ...stateMethods,

    // Adaptive Mood batch size: 80 titles on paid Decisions models (1 non-autoregressive pass = 4 pages),
    // 40 titles on :free Decisions and Chat models.
    _aiRerankOn() {
      return typeof veraAi !== "undefined" && (typeof veraAi.rerankEnabled === "function" ? veraAi.rerankEnabled() : (typeof veraAi.enabled === "function" && veraAi.enabled()));
    },
    async moodBatchSize() {
      if (!this._aiRerankOn()) return 40;
      const model = veraAi.model();
      if (/:free$/i.test(model)) return 40;
      const isDec = await veraAi.isDecisionModel(model).catch(() => false);
      return isDec ? 80 : 40;
    },

    // Mood-specific TMDB discover params with sensible vote floors + maxVotes precedence (MoodSpec.lean §4).
    moodDiscoverParams(side, page, { slice = "main", softVotes = true, adultOnly = false } = {}) {
      const movie = veraSearch.media(side) === "movie";
      const maxVotes = Number(side.maxVotes) || 0;
      const p = veraSearch.params(slice === "main" ? side : { ...side, sort: slice === "rated" ? "rated" : "popular", reverse: false }, page);
      if (slice === "recent") {
        const dateKey = (movie ? "primary_release_date" : "first_air_date") + ".gte";
        const since = new Date(Date.now() - 365 * 86400000).toISOString().slice(0, 10);
        if (!p[dateKey] || since > p[dateKey]) p[dateKey] = since;
      }
      if (maxVotes > 0) {
        p["vote_count.lte"] = maxVotes;
        p["vote_count.gte"] = Math.min(maxVotes, 50);
      } else if (adultOnly) {
        if (slice === "rated" || side.sort === "rated") p["vote_count.gte"] = movie ? 5 : 3;
        else delete p["vote_count.gte"];
      } else if (slice === "recent") p["vote_count.gte"] = movie ? 25 : 10;
      else if (slice === "rated") p["vote_count.gte"] = movie ? 150 : 50;
      else if (side.sort === "rated") p["vote_count.gte"] = movie ? 300 : 80;
      else if (!softVotes) {
        if (Number(side.rating) > 0) p["vote_count.gte"] = movie ? 10 : 5;
        else delete p["vote_count.gte"];
      }
      else if (side.sort === "newest") p["vote_count.gte"] = movie ? 20 : 10;
      else if (Number(side.rating) > 0) p["vote_count.gte"] = movie ? 50 : 20;
      else p["vote_count.gte"] = movie ? 25 : 10;
      return p;
    },

    // Fetch Batch 0 across all active lenses (TMDB multi-lens + optional Seeds + optional AniList)
    // with independent per-lens paging state (`lensState[lens.id]`) and shared wall-clock budget.
    async fetchMoodBatch0(lenses, {
      mood = null,
      targetSize = 40,
      sort = "popular",
      reverse = false,
      hideWatched = false,
      excludeTmdbKeys = null,
      kids = false,
      rules = null,
      includeExternal = true,
      cacheOnlyAnilist = false,
      describe = false, // (Browse only: Home's rows never send a description, nor wait for one)
      eff = {},
      deadline = Date.now() + 5500,
      check = () => {},
    } = {}) {
      const activeLenses = Array.isArray(lenses) ? lenses.filter(Boolean) : [];
      const gateRules = rules || (sources ? sources.buildGateRules(mood || {}, { ...eff, hideWatched }, { kids, excludeTmdbKeys }) : null);
      const adultOnly = !!(gateRules && gateRules.adultOnlyMood);
      const lensState = {};
      const totals = { movie: 0, tv: 0 };
      const primaryLenses = new Map();
      for (const lens of activeLenses) {
        const media = veraSearch.media(lens);
        if (!primaryLenses.has(media)) primaryLenses.set(media, lens);
      }

      const filterRows = (results, lens, opts) => {
        const media = veraSearch.media(lens);
        const minVotes = this.moodDiscoverParams(lens, 1, { ...(opts || {}), adultOnly })["vote_count.gte"] || 0;
        const out = [];
        for (const t of results || []) {
          if (!t || !t.id) continue;
          const row = { key: `${media}:${t.id}`, t, media, lensId: lens.id, requiredAnyGenres: lens.requiredAnyGenres, minVotes, source: "discover" };
          if (gateRules && sources) {
            if (!sources.candidateEligible(row, gateRules)) continue;
          } else {
            if (!veraSearch.accepts(t, lens)) continue;
            if (hideWatched && excludeTmdbKeys && excludeTmdbKeys.has(`${media}/${t.id}`)) continue;
          }
          out.push(row);
        }
        return out;
      };

      const appendFallback = (exact, broad) => {
        const byId = new Map();
        for (const item of [...exact.results, ...broad.results]) {
          if (item?.id && !byId.has(item.id)) byId.set(item.id, item);
        }
        return { ...broad, results: [...byId.values()], total_results: Math.max(Number(exact.total_results) || 0, Number(broad.total_results) || 0) };
      };

      let timedOut = false;
      const fetchLens = async (lens) => {
        const media = veraSearch.media(lens);
        const lid = lens.id || media;
        const state = { lens, media, nextPage: 1, lastPage: 1, usedFallback: false, usedSoftVotes: true, exhausted: false };
        lensState[lid] = state;
        const allowRecent = !lens.decades?.length && !lens.recentDays && !(lens.minAgeDays >= 365);
        let p1 = await withDeadline(
          veraSearch.get("discover/" + media, this.moodDiscoverParams(lens, 1, { slice: "main", softVotes: true, adultOnly })),
          deadline,
          null,
        );
        check();
        if (!p1 || !Array.isArray(p1.results)) {
          if (Date.now() >= deadline - 50) timedOut = true;
          state.lastPage = 0;
          state.exhausted = true;
          return [];
        }
        state.nextPage = 2;
        let effLens = lens;
        // Keyword fallback: NEVER drop keywords when lens.keepKeywords is true (e.g. Scary TV, Date night TV!)
        if (!lens.keepKeywords && Array.isArray(lens.keywords) && lens.keywords.length && p1.results.length < 15 && Date.now() < deadline - 250) {
          const broad = await withDeadline(
            veraSearch.get("discover/" + media, this.moodDiscoverParams({ ...lens, keywords: [] }, 1, { slice: "main", softVotes: true, adultOnly })),
            deadline,
            null,
          );
          check();
          if (broad && Array.isArray(broad.results) && broad.results.length) {
            p1 = appendFallback(p1, broad);
            effLens = { ...lens, keywords: [] };
            state.usedFallback = true;
          }
        }
        if (sort === "newest" && p1.results.length < 15 && Date.now() < deadline - 250) {
          const softer = await withDeadline(
            veraSearch.get("discover/" + media, this.moodDiscoverParams(effLens, 1, { slice: "main", softVotes: false, adultOnly })),
            deadline,
            null,
          );
          check();
          if (softer && Array.isArray(softer.results) && softer.results.length > p1.results.length) {
            p1 = appendFallback(p1, softer);
            state.usedSoftVotes = false;
          }
        }
        const lp = Math.min(Number(p1.total_pages) || 0, 500);
        state.lastPage = lp;
        totals[media] = Math.max(totals[media], Number(p1.total_results) || 0);

        const slices = [filterRows(p1.results, effLens, { softVotes: state.usedSoftVotes })];
        const multiLens = activeLenses.length > 1;
        if (sort === "popular" && !reverse && Date.now() < deadline - 250) {
          const tasks = [];
          let requestedP2 = false;
          if (!multiLens && lp > 1) {
            requestedP2 = true;
            tasks.push(withDeadline(veraSearch.get("discover/" + media, this.moodDiscoverParams(effLens, 2, { slice: "main", adultOnly })), deadline, null).then((r) => ({ r, pg: 2 })));
          }
          if (primaryLenses.get(media) === lens) {
            tasks.push(withDeadline(veraSearch.get("discover/" + media, this.moodDiscoverParams(effLens, 1, { slice: "rated", adultOnly })), deadline, null).then((r) => ({ r, pg: 0, slice: "rated" })));
          }
          if (targetSize > 40 && primaryLenses.get(media) === lens) {
            if (allowRecent) {
              tasks.push(withDeadline(veraSearch.get("discover/" + media, this.moodDiscoverParams(effLens, 1, { slice: "recent", adultOnly })), deadline, null).then((r) => ({ r, pg: 0, slice: "recent" })));
            } else {
              const extraPg = requestedP2 ? 3 : 2;
              if (lp >= extraPg) {
                tasks.push(withDeadline(veraSearch.get("discover/" + media, this.moodDiscoverParams(effLens, extraPg, { slice: "main", adultOnly })), deadline, null).then((r) => ({ r, pg: extraPg })));
              }
            }
          }
          if (tasks.length) {
            const extra = await Promise.all(tasks);
            check();
            let contiguousPg = 1;
            for (const { r, slice } of extra.filter((x) => x.pg === 0)) {
              if (r && Array.isArray(r.results)) slices.push(filterRows(r.results, effLens, { slice }));
            }
            for (const { r, pg } of extra.filter((x) => x.pg > 0).sort((a, b) => a.pg - b.pg)) {
              if (r && Array.isArray(r.results)) {
                slices.push(filterRows(r.results, effLens, { softVotes: state.usedSoftVotes }));
                if (pg === contiguousPg + 1) contiguousPg = pg;
              } else {
                break;
              }
            }
            state.nextPage = contiguousPg + 1;
          }
        } else if ((sort !== "popular" || reverse) && Date.now() < deadline - 250) {
          const pagesNeeded = multiLens ? (targetSize > 40 ? 2 : 1) : (targetSize > 40 ? 4 : 2);
          const extraPages = [];
          for (let pg = 2; pg <= pagesNeeded && pg <= lp; pg++) {
            extraPages.push(withDeadline(veraSearch.get("discover/" + media, this.moodDiscoverParams(effLens, pg, { slice: "main", softVotes: state.usedSoftVotes, adultOnly })), deadline, null).then((r) => ({ r, pg })));
          }
          if (extraPages.length) {
            const extra = await Promise.all(extraPages);
            check();
            let contiguousPg = 1;
            for (const { r, pg } of extra.sort((a, b) => a.pg - b.pg)) {
              if (r && Array.isArray(r.results)) {
                slices.push(filterRows(r.results, effLens, { softVotes: state.usedSoftVotes }));
                if (pg === contiguousPg + 1) contiguousPg = pg;
              } else {
                break;
              }
            }
            state.nextPage = contiguousPg + 1;
          }
        }
        state.exhausted = state.nextPage > state.lastPage;
        // Round-robin interleave slices within this lens
        const merged = [];
        const localSeen = new Set();
        const maxSlice = Math.max(...slices.map((sl) => sl.length), 0);
        for (let i = 0; i < maxSlice; i++) {
          for (const sl of slices) {
            const row = sl[i];
            if (!row || localSeen.has(row.key)) continue;
            localSeen.add(row.key);
            merged.push(row);
          }
        }
        return merged;
      };

      const extDeadline = Math.min(deadline, Date.now() + 4500);
      const tmdbPromise = Promise.all(activeLenses.map(fetchLens));
      const seedPromise = (includeExternal && sources && mood && Array.isArray(mood.seeds) && mood.seeds.length)
        ? withDeadline(sources.fetchSeedCandidates(mood.seeds, gateRules, { deadline: extDeadline, check }), extDeadline, [])
        : Promise.resolve([]);
      const anilistPromise = (includeExternal && sources && mood && sources.shouldUseAnilist(mood, eff))
        ? withDeadline(sources.fetchAnilistCandidates(mood, gateRules, { deadline: extDeadline, cacheOnly: cacheOnlyAnilist, check }), extDeadline, [])
        : Promise.resolve([]);
      const catalogPromise = (includeExternal && veraCatalog && typeof veraCatalog.fetchMoodCandidates === "function" && veraCatalog.enabled())
        ? withDeadline(veraCatalog.fetchMoodCandidates(mood, eff, gateRules, {
            deadline: extDeadline,
            limit: Math.min(60, Math.max(40, targetSize)),
            check,
            sources,
          }), extDeadline, [])
        : Promise.resolve([]);

      const describes = !!(describe && mood && sources && veraCatalog && !kids && this._describes(mood, { sort, reverse }));
      const askedFor = describes ? this._descriptionKey(mood) : null;
      const describedPromise = describes
        ? withDeadline(veraCatalog.fetchMoodSearch(mood.line, mood, eff, gateRules, { deadline: extDeadline, check, sources }), extDeadline, null)
        : null;

      const [perLens, seedLists, anilistRows, catalogRows] = await Promise.all([tmdbPromise, seedPromise, anilistPromise, catalogPromise]);
      check();
      // (no search, a failed one and one that found nothing all leave the Mood's other sources as they are)
      let describedRows = [];
      if (describedPromise) {
        const rows = await withDeadline(describedPromise, Math.min(extDeadline, Date.now() + DESCRIPTION_GRACE_MS), null);
        check();
        describedRows = veraVectors.accept(askedFor, this._descriptionKey(mood), rows);
      }

      // Interleave pre-pooled multi-DB catalog, seeds, and AniList alongside TMDB lenses so all sources compete fairly.
      // Prioritize catalog rows first for Highest Rated, Hidden Gems (maxVotes), and cross-DB subgenre moods.
      const perMedia = sources ? ["movie", "tv"].map((media) => sources.mergeMoodLenses(
        perLens.filter((_, idx) => veraSearch.media(activeLenses[idx]) === media), { sort, reverse },
      )) : perLens;
      const isGemMood = !!(mood && (
        mood.obscurity === "gems"
        || Number(mood.maxVotes) > 0
        || (Array.isArray(mood.lenses) && mood.lenses.some((l) => Number(l && l.maxVotes) > 0))
      ));
      const catalogLead = !!(catalogRows.length && (sort === "rated" || isGemMood || (mood && Array.isArray(mood.subgenres) && mood.subgenres.length)));
      const otherLists = catalogLead
        ? [catalogRows, ...seedLists, ...(anilistRows.length ? [anilistRows] : []), ...perMedia]
        : [...seedLists, ...(catalogRows.length ? [catalogRows] : []), ...(anilistRows.length ? [anilistRows] : []), ...perMedia];
      const allLists = describedRows.length ? [describedRows, ...otherLists] : otherLists;
      const merged = sources
        ? sources.mergeMoodLenses(allLists, { sort, reverse, rules: gateRules })
        : (() => {
          const out = [], seen = new Set();
          const maxLen = Math.max(...allLists.map((l) => l.length), 0);
          for (let i = 0; i < maxLen; i++) {
            for (const l of allLists) {
              const row = l[i];
              if (!row || seen.has(row.key)) continue;
              seen.add(row.key);
              out.push(row);
            }
          }
          return out;
        })();
      let combined = merged;
      if (describedRows.length) {
        const rankOf = new Map(describedRows.map((r) => [r.key, r.vectorRank]));
        combined = veraVectors.leadWith(Math.floor(targetSize / 2), describedRows, merged)
          .map((r) => (rankOf.has(r.key) ? { ...r, vectorRank: rankOf.get(r.key) } : r));
      }

      const batch = combined.slice(0, targetSize);
      const spill = combined.slice(targetSize);
      const hasMorePages = Object.values(lensState).some((ls) => ls.nextPage <= ls.lastPage);
      return { batch, spill, rawTotal: totals.movie + totals.tv, hasMorePages, lensState, timedOut };
    },

    // Helper: lookup already-known IMDb ID for a TMDB candidate (zero network)
    _knownImdbId(media, tmdbId, resolvedMap = null) {
      const k = `${media}:${tmdbId}`;
      if (resolvedMap && resolvedMap.has(k)) return resolvedMap.get(k);
      if (veraSearch && veraSearch.imdbMem && /^tt\d+$/.test(veraSearch.imdbMem[k] || "")) return veraSearch.imdbMem[k];
      if (veraSearch && typeof veraSearch.readForYouImdb === "function") {
        const fy = veraSearch.readForYouImdb(media, tmdbId);
        if (fy) return fy;
      }
      const disk = host.storage.get("searchImdb", null);
      if (disk && /^tt\d+$/.test(disk[k] || "")) return disk[k];
      return null;
    },

    // Enqueue uncached mood/seed titles into veraTags.warm() WITH imdbId so TVDB, TVmaze & AIOMetadata actually warm!
    warmMoodTitles(rows, taste = null, maxRows = 8, resolvedMap = null) {
      if (typeof veraTags === "undefined" || !host.apiKey("tmdbKey")) return;
      const jobs = [];
      for (const r of (rows || []).slice(0, maxRows)) {
        if (!r || !r.t || !r.t.id) continue;
        const type = r.media === "movie" ? "movie" : "series";
        const isAnime = Array.isArray(r.t.genre_ids) && r.t.genre_ids.includes(16) && r.t.original_language === "ja";
        const imdbId = r.imdbId || (r.t && r.t._imdbId) || this._knownImdbId(r.media, r.t.id, resolvedMap);
        jobs.push({
          key: `${r.media}/${r.t.id}`,
          type,
          tmdbId: r.t.id,
          ...(imdbId ? { imdbId } : {}),
          title: String(r.t.title || r.t.name || ""),
          isAnime,
          full: true,
        });
      }
      if (taste && Array.isArray(taste.watched)) {
        const mem = veraTags.readTmdbMem();
        const idsMap = (mem && mem.ids) || {};
        let seedCount = 0;
        for (const w of taste.watched) {
          if (seedCount >= 4) break;
          if (!w || !w.imdbId) continue;
          const meta = idsMap[w.imdbId];
          const tmdbId = (meta && meta[0]) || veraTags.tmdbIdForImdb(w.type, w.imdbId);
          if (!tmdbId) continue;
          const media = w.type === "movie" ? "movie" : "tv";
          const curTag = veraTags.tagFor(w.type, tmdbId);
          if (curTag && curTag.imdbEnriched) continue;
          jobs.push({
            key: `${media}/${tmdbId}`,
            type: w.type,
            tmdbId,
            imdbId: w.imdbId,
            title: w.name || "",
            isAnime: w.lang === "ja" && Array.isArray(w.genres) && w.genres.includes("Animation"),
            full: true,
          });
          seedCount++;
        }
      }
      if (jobs.length) veraTags.warm(jobs, (p, q) => veraSearch.get(p, q));
    },

    // Pull next page(s) across per-lens cursors (working on a copy and committing ONLY on completion).
    // Overflow stays buffered in `spill` WITHOUT being marked `seen` until emitted; cursors advance ONLY on successful fetches!
    async _pullNextFromLenses(stream, need, { maxRounds = 3, check = () => {}, valid = () => true } = {}) {
      const workState = {};
      for (const [lid, ls] of Object.entries(stream.lensState || {})) {
        const nextOv = stream.nextPage && Number(stream.nextPage[ls.media]);
        const lastOv = stream.lastPages && Number(stream.lastPages[ls.media]);
        workState[lid] = {
          ...ls,
          nextPage: nextOv > ls.nextPage ? nextOv : ls.nextPage,
          lastPage: lastOv > 0 ? lastOv : ls.lastPage,
          failed: false,
        };
      }
      const isSorted = stream.sort !== "popular" || !!stream.reverse;
      let spill = Array.isArray(stream.spill) ? [...stream.spill] : [];
      const seen = new Set(stream.seenKeys || []);
      const addedKeys = [];
      const raw = [];

      // For popular (unsorted), drain buffered spill first; for sorted modes, merge spill + newly fetched heads in sort order!
      if (!isSorted) {
        const nextSpill = [];
        for (const item of spill) {
          if (!item || seen.has(item.key)) continue;
          if (stream.rules && sources && !sources.candidateEligible(item, stream.rules)) continue;
          if (stream.excludeTmdbKeys && stream.excludeTmdbKeys.has(`${item.media}/${item.t.id}`)) continue;
          if (raw.length < need) {
            seen.add(item.key);
            addedKeys.push(item.key);
            raw.push(item);
          } else {
            nextSpill.push(item);
          }
        }
        spill = nextSpill;
      }

      let rounds = 0;
      while ((isSorted ? (raw.length + spill.length) < need : raw.length < need) && rounds < maxRounds) {
        if (!valid()) return null;
        check();
        const live = Object.values(workState).filter((ls) => !ls.failed && ls.nextPage <= ls.lastPage);
        if (!live.length) break;
        rounds++;
        const fetched = await Promise.all(live.map(async (ls) => {
          const pg = ls.nextPage;
          const effLens = ls.usedFallback ? { ...ls.lens, keywords: [] } : ls.lens;
          const params = this.moodDiscoverParams(effLens, pg, { softVotes: ls.usedSoftVotes !== false, adultOnly: !!(stream.rules && stream.rules.adultOnlyMood) });
          const r = await veraSearch.get("discover/" + ls.media, params).catch(() => null);
          if (!r || !Array.isArray(r.results)) {
            ls.failed = true;
            return [];
          }
          // Advance cursor ONLY after a successful fetch!
          ls.nextPage = pg + 1;
          if (Number(r.total_pages) > 0) ls.lastPage = Math.min(Number(r.total_pages), 500);
          return r.results.map((t) => ({ key: `${ls.media}:${t.id}`, t, media: ls.media, lensId: ls.lens.id, requiredAnyGenres: effLens.requiredAnyGenres, minVotes: params["vote_count.gte"] || 0, source: "discover" })).filter((row) => {
            if (!row.t || !row.t.id) return false;
            if (stream.rules && sources) return sources.candidateEligible(row, stream.rules);
            return veraSearch.accepts(row.t, effLens);
          });
        }));
        if (!valid()) return null;
        check();
        const listsToMerge = isSorted && spill.length ? [spill, ...fetched] : fetched;
        const merged = sources
          ? sources.mergeMoodLenses(listsToMerge, { sort: stream.sort, reverse: stream.reverse, rules: stream.rules })
          : listsToMerge.flat();

        if (isSorted) {
          spill = merged.filter((item) => item && !seen.has(item.key) && !(stream.excludeTmdbKeys && stream.excludeTmdbKeys.has(`${item.media}/${item.t.id}`)));
        } else {
          const spillKeys = new Set(spill.map((x) => x && x.key).filter(Boolean));
          for (const item of merged) {
            if (!item || seen.has(item.key)) continue;
            if (stream.excludeTmdbKeys && stream.excludeTmdbKeys.has(`${item.media}/${item.t.id}`)) continue;
            if (raw.length < need) {
              seen.add(item.key);
              addedKeys.push(item.key);
              raw.push(item);
            } else if (!spillKeys.has(item.key)) {
              spillKeys.add(item.key);
              spill.push(item);
            }
          }
        }
      }

      if (isSorted && spill.length && raw.length < need) {
        const nextSpill = [];
        const sortedSpill = sources
          ? sources.mergeMoodLenses([spill], { sort: stream.sort, reverse: stream.reverse, rules: stream.rules })
          : spill;
        for (const item of sortedSpill) {
          if (!item || seen.has(item.key)) continue;
          if (stream.excludeTmdbKeys && stream.excludeTmdbKeys.has(`${item.media}/${item.t.id}`)) continue;
          if (raw.length < need) {
            seen.add(item.key);
            addedKeys.push(item.key);
            raw.push(item);
          } else {
            nextSpill.push(item);
          }
        }
        spill = nextSpill;
      }

      if (!valid()) return null;
      check();
      for (const ls of Object.values(workState)) delete ls.failed;
      return { raw, spill, workState, addedKeys };
    },

    // Double-buffered rolling AI Mood paging (per-lens cursor safe; supports "raw", "det", and AI tags).
    startMoodPrefetch(stream, moodPoolKey) {
      if (!stream || stream.prefetch || stream.aborted || stream.exhausted) return;
      if (stream.ranked.length >= this.MOOD_AI_MAX_BUFFERED) return;
      const streamValid = () => {
        if (stream.aborted || this.moodPools.get(moodPoolKey) !== stream || !stream.viewerActive()) return false;
        if (!stream.allowPersonalRank) return stream.aiTag === "raw";
        const aiOn = this._aiRerankOn();
        const curTag = aiOn && typeof veraAi.cacheTag === "function" ? veraAi.cacheTag() : "det";
        return curTag === stream.aiTag;
      };
      if (!streamValid()) return;

      const task = (async () => {
        try {
          const need = Math.min(stream.batchSize, this.MOOD_AI_MAX_BUFFERED - stream.ranked.length);
          if (need <= 0) return;
          const maxRounds = Object.keys(stream.lensState || {}).length > 1 ? 3 : (stream.batchSize > 40 ? 4 : 3);
          const pulled = await this._pullNextFromLenses(stream, need, { maxRounds, valid: streamValid });
          if (!pulled || !streamValid()) return;

          // Commit cursor updates atomically after pull completes
          stream.lensState = pulled.workState;
          stream.spill = pulled.spill;

          const raw = pulled.raw;
          for (const row of raw) stream.seenKeys.add(row.key);
          if (!raw.length) {
            stream.exhausted = !stream.spill.length && !Object.values(stream.lensState).some((ls) => ls.nextPage <= ls.lastPage);
            return;
          }
          let ordered = raw;
          if (stream.libPending) {
            const nowPending = typeof veraSearch.libraryState === "function" && (veraSearch.libraryState() === "theirs" || (typeof veraSearch.libraryOnItsWay === "function" && veraSearch.libraryOnItsWay()));
            if (!nowPending) {
              stream.libPending = false;
              stream.taste = veraRecs.tasteSnapshot(stream.viewer);
              if (stream.hideWatched) stream.excludeTmdbKeys = stream.taste.excludeTmdbKeys;
            }
          }
          if (raw.length > 1 && !stream.libPending && stream.allowPersonalRank) {
            ordered = this.rankMoodDeterministic(raw, stream.mood, stream.taste);
            if (this._aiRerankOn()) {
              const ranked = await veraAi.rerankMood(
                stream.mood,
                ordered,
                stream.taste,
                {
                  viewerId: stream.viewer,
                  stremioId: stream.stremioId,
                  filterHash: stream.filterHash,
                  poolSize: stream.batchSize,
                  cache: false,
                  deadline: Date.now() + 6000,
                  priority: false,
                  valid: streamValid,
                  ...veraRecs.viewerTaste(),
                  kids: stream.kidsAge || 0,
                },
              ).catch(() => ({ list: raw, applied: false }));
              if (!streamValid()) return;
              if (ranked.applied) ordered = ranked.list;
            }
          }
          stream.ranked.push(...ordered);
          stream.exhausted = !stream.spill.length && !Object.values(stream.lensState).some((ls) => ls.nextPage <= ls.lastPage);
          this.warmMoodTitles(ordered, null, 6);
        } catch (_) { /* background best-effort */ } finally {
          if (stream.prefetch === task) stream.prefetch = null;
        }
      })();
      stream.prefetch = task;
    },

    // Seamless deduped TMDB fallthrough past MOOD_AI_MAX_BUFFERED (400 items) with per-lens cursors + fail-closed gate.
    async fetchMoodFallthroughPage(pool, page, check = () => {}) {
      if (!pool.fallthroughPages) pool.fallthroughPages = new Map();
      const cached = pool.fallthroughPages.get(page);
      if (cached) return cached;
      pool.aborted = true;
      if (pool.prefetch) {
        await pool.prefetch.catch(() => {});
        check();
      }
      const pulled = await this._pullNextFromLenses(pool, 20, { maxRounds: 4, check, valid: () => true });
      check();
      if (!pulled) return { rows: [], more: false };
      pool.lensState = pulled.workState;
      pool.spill = pulled.spill;
      for (const k of pulled.addedKeys) pool.seenKeys.add(k);
      const more = pool.spill.length > 0 || Object.values(pool.lensState).some((ls) => ls.nextPage <= ls.lastPage);
      const out = { rows: pulled.raw, more };
      pool.fallthroughPages.set(page, out);
      return out;
    },

    // MoodSpec.lean popPriorMilli / posPriorMilli: each stays in [0.975, 1].
    moodPopPrior(pop) {
      return 0.975 + 0.025 * Math.min(55, Math.max(0, Number(pop) || 0)) / 55;
    },
    moodPosPrior(idx, count) {
      return 1 - Math.min(0.025, 0.05 * Math.max(0, idx) / Math.max(20, count * 2));
    },

    // Deterministic cross-DB viewer-personalized Mood ranker (uses veraTags cross-DB sub-genre/keyword fit,
    // mood.avoid penalty, multi-lens consensus bonus, and veraTaste multi-interest + MMR slate optimization).
    rankMoodDeterministic(batch, mood, taste) {
      if (!Array.isArray(batch) || batch.length <= 1 || !veraTaste || typeof veraTaste.tasteOptimizeSlate !== "function") return batch || [];
      const clusters = (taste && Array.isArray(taste.clusters)) ? taste.clusters : [];
      const topGenreIds = (taste && Array.isArray(taste.topGenreIds)) ? taste.topGenreIds : [];
      const multiLangs = (taste && Array.isArray(taste.multiLangs)) ? taste.multiLangs : [];
      const langMap = new Map(multiLangs.map((x) => [x.lang, x.share]));
      const fakeScores = new Map(topGenreIds.map((g, i) => [g, Math.max(0.1, 0.5 - i * 0.08)]));
      const ignorePop = mood?.obscurity === "gems" || Number(mood?.maxVotes) > 0;
      const mediaLenses = sources ? sources.moodToLenses(mood, { type: "all" }, this._isKidsNow()) : [];
      const subgenreFit = (media) => (mood?.subgenres || []).flatMap((key) =>
        veraGenres?.subgenreByKey(key)?.[media === "tv" ? "tvGenres" : "tmdbGenres"] || []);
      const moodGenreFit = (media, genres) => {
        const lenses = mediaLenses.filter((lens) => lens.media === media);
        const sub = subgenreFit(media);
        const matchesSub = sub.some((id) => genres.includes(id));
        if (!lenses.length) return sub.length ? (matchesSub ? 1.35 : 0.75) : 1;
        let best = 0.75;
        for (const lens of lenses) {
          const required = Object.keys(lens.genres).filter((id) => lens.genres[id] === 1).map(Number);
          const any = lens.requiredAnyGenres || lens.anyGenres;
          if (required.some((id) => !genres.includes(id)) || (any.length && !any.some((id) => genres.includes(id)))) continue;
          const fit = required.length || any.length ? (matchesSub ? 1.35 : 1.28) : (matchesSub ? 1.20 : 1);
          best = Math.max(best, fit);
        }
        return best;
      };
      const tagSnap = veraTags && typeof veraTags.snapshot === "function" ? veraTags.snapshot() : null;
      const slateIn = batch.map((row, idx) => {
        const raw = (row && row.t) || row || {};
        const gIds = Array.isArray(raw.genre_ids) ? raw.genre_ids : (Array.isArray(row.genreIds) ? row.genreIds : []);
        const title = String(raw.title || raw.name || row.name || "");
        const date = String(raw.release_date || raw.first_air_date || row.date || row.year || "");
        const lang = String(raw.original_language || row.lang || "");
        const mType = row.media === "movie" || row.type === "movie" ? "movie" : "series";
        const tmdbId = Number(raw.id || row.tmdbId) || 0;
        const tuple = [tmdbId, title, "", gIds, date, 0, Number(raw.vote_average ?? row.voteAverage) || 0, Number(raw.vote_count ?? row.voteCount) || 0, Number(raw.popularity ?? row.popularity) || 0, lang];
        // Fit first (MoodSpec.lean section 7): rating quality without the popularity curve; popularity and the
        // source's own order are each a [0.975, 1] tie-breaker, so neither can beat one step of mood fit.
        const pop = tuple[8];
        const lowData = !ignorePop && pop < 4 && tuple[7] < 30 ? 0.45 : 1;
        const q = veraTaste.tasteQualityScore(tuple, 150, { ignorePop: true }) * lowData;
        const popPrior = ignorePop ? 1 : this.moodPopPrior(pop);
        const lBoost = 1 + 0.35 * (langMap.get(lang) || 0);
        let rawTasteSignal = 0.45;
        if (clusters.length || topGenreIds.length || taste?.negGenres?.size || taste?.negLangs?.size) {
          const mf = veraTaste.tasteMultiInterestFit(tuple, {
            clusters, genreScores: fakeScores, total: fakeScores.size ? 1 : 0, type: mType,
            negGenres: taste?.negGenres, negLangs: taste?.negLangs, posGenres: taste?.posGenres, posLangs: taste?.posLangs,
          });
          rawTasteSignal = 3 * mf.score;
        }
        const tasteNudge = Math.min(1.18, Math.max(0.85, 0.85 + 0.33 * rawTasteSignal * lBoost));
        const media = mType === "movie" ? "movie" : "tv";
        const genreFit = moodGenreFit(media, gIds);
        const posPrior = this.moodPosPrior(idx, batch.length);
        const tagEntry = tagSnap && tmdbId ? tagSnap.tagFor(mType, tmdbId) : null;
        const tagFit = sources ? sources.computeTagFit(tagEntry, mood, raw.overview || "", media) : 1;
        const consensus = sources ? sources.computeConsensusBonus(row.lensHits || 1) : 1;
        const descriptionFit = veraVectors ? veraVectors.fit(row.vectorRank) : 1;
        return { r: tuple, row, rel: q * genreFit * tasteNudge * popPrior * posPrior * tagFit * consensus * descriptionFit, genres: gIds, clusterId: 0 };
      });
      const opt = veraTaste.tasteOptimizeSlate(slateIn, {
        targetGenreDist: null,
        clusters,
        limit: slateIn.length,
        klLambda: 0,
        clusterLambda: 0,
        mmrLambda: 0.09,
        stemPenalty: 0.35,
        exploreSlots: 0,
        enforceFranchiseCap: false,
      });
      return opt.map((x) => x.row);
    },

    // Resolve canonical mood recipe for browse() (H3 fix: JS is single source of truth; validates kids safety
    // and rejects deleted or restricted mood IDs rather than falling back to an ad-hoc recipe!).
    resolveBrowseMood(f, kids = false) {
      if (!f || !f.mood) return { ok: false };
      const id = f.mood.id;
      if (id) {
        const st = this.readMoodsRaw();
        const found = this.moodById(id, st, kids);
        if (found) return { ok: true, mood: found };
        if (kids && this.moodById(id, st, false)) return { ok: false, restricted: true };
        const hasInline = (f.genres && Object.keys(f.genres).length > 0)
          || (Array.isArray(f.anyGenres) && f.anyGenres.length > 0)
          || (Array.isArray(f.keywords) && f.keywords.length > 0)
          || (Array.isArray(f.lenses) && f.lenses.length > 0)
          || (Array.isArray(f.subgenres) && f.subgenres.length > 0)
          || (Array.isArray(f.seeds) && f.seeds.length > 0);
        if (/^custom_/.test(String(id)) || f.mood.custom || !hasInline) {
          return { ok: false, missing: true };
        }
      }
      // Fallback ONLY for ad-hoc inline mood fixtures with explicit filter fields
      return { ok: true, mood: { ...f.mood, genres: f.genres, anyGenres: f.anyGenres, tvGenres: f.tvGenres, excludeGenres: f.excludeGenres, keywords: f.keywords, tvKeywords: f.tvKeywords, excludeKeywords: f.excludeKeywords, subgenres: f.subgenres, anilist: f.anilist, seeds: f.seeds, languages: f.languages, decades: f.decades, rating: f.rating, length: f.length, obscurity: f.obscurity, maxVotes: f.maxVotes, minAgeDays: f.minAgeDays, keepTvKeywords: f.keepTvKeywords, companies: f.companies, networks: f.networks, avoid: f.avoid, lenses: f.lenses } };
    },

    // Handles ALL Mood browse paths (popular, newest, rated, az, and reverse!) so canonical lenses,
    // seeds, AniList, exclusions, and keepKeywords are NEVER bypassed on sort/reverse changes (H3 fix).
    async runMoodBrowse({ f, page, request, s, viewer, stremioId, valid, check, resolveRows }) {
      if (!f || !f.mood) return null;
      const kidsAge = this._kidsAgeNow();
      const kids = kidsAge > 0;
      const resolvedMood = this.resolveBrowseMood(f, kids);
      if (!resolvedMood.ok) {
        s.total = 0;
        s.more = false;
        s.items = [];
        s.pending = false;
        if (request) return { handled: true, result: veraSearch.browseResult(s) };
        return { handled: true, items: [], more: false, total: 0 };
      }
      const mood = resolvedMood.mood;
      s.types = this.moodTypes(mood, kids);
      const allowPersonalRank = !f.reverse && (f.sort === "popular" || !!(f.mood.rankForYou && (f.sort === "newest" || f.sort === "rated")));
      const aiOn = allowPersonalRank && this._aiRerankOn();

      // Viewer-chosen overrides from Search grid (kept separate from built-in recipe defaults)
      const viewerGenres = f.viewerGenres || (f.mood.id ? {} : (f.genres || {}));
      const eff = {
        type: f.type || mood.type || "all",
        sort: f.sort || "popular",
        reverse: !!f.reverse,
        viewerGenres,
        decades: Array.isArray(f.decades) && f.decades.length ? f.decades : (Array.isArray(mood.decades) ? mood.decades : []),
        languages: Array.isArray(f.languages) && f.languages.length ? f.languages : (Array.isArray(mood.languages) ? mood.languages : []),
        rating: Math.max(Number(f.rating) || 0, Number(mood.rating) || 0),
        length: f.length && f.length !== "any" ? f.length : (mood.length || "any"),
        obscurity: f.obscurity || mood.obscurity || "any",
        maxVotes: Number(f.maxVotes || mood.maxVotes) || (mood.obscurity === "gems" ? 2500 : 0),
        minAgeDays: Math.max(Number(f.minAgeDays) || 0, Number(mood.minAgeDays) || 0),
        excludeGenres: [...new Set([...(Array.isArray(mood.excludeGenres) ? mood.excludeGenres : []), ...(Array.isArray(f.excludeGenres) ? f.excludeGenres : [])])],
        excludeKeywords: [...new Set([...(Array.isArray(mood.excludeKeywords) ? mood.excludeKeywords : []), ...(Array.isArray(f.excludeKeywords) ? f.excludeKeywords : [])])],
        unreleased: !!f.unreleased,
        hideWatched: f.hideWatched !== false,
        mood: f.mood,
        kids: kidsAge || 0,
      };
      if (s.types.length === 1) eff.type = s.types[0];
      const lenses = sources ? sources.moodToLenses(mood, eff, kids) : [];
      if (!lenses.length) {
        s.total = 0;
        s.more = false;
        s.items = [];
        s.pending = false;
        if (request) return { handled: true, result: veraSearch.browseResult(s) };
        return { handled: true, items: [], more: false, total: 0 };
      }

      const recipeSig = this.moodRecipeSig(mood, eff);
      s.recipeSig = recipeSig;
      const aiTag = aiOn && typeof veraAi.cacheTag === "function" ? veraAi.cacheTag() : (allowPersonalRank ? "det" : "raw");
      const moodPoolKey = `${viewer}:${stremioId || ""}:${mood.id || mood.name || "mood"}:${recipeSig}:${aiTag}`;

      if (page === 1) {
        for (const [k, st] of this.moodPools) {
          if (k !== moodPoolKey && st) st.aborted = true;
        }
      }

      const existing = page > 1 ? this.moodPools.get(moodPoolKey) : null;
      // H1 fix: returning to a kept grid after opening another mood revives its aborted pool if still valid
      if (existing && existing.aborted && typeof existing.viewerActive === "function" && existing.viewerActive()) {
        existing.aborted = false;
      }
      // M1 fix: keep requested page even if pool was evicted (fill loop serves real offset; synced edits
      // change recipeSig and trigger client-side page-1 restart cleanly without skipping titles!)
      const effectivePage = page;
      if (existing && (!existing.served || !existing.served.has(effectivePage))) {
        const nextCursor = typeof existing.cursor === "number" ? existing.cursor : (effectivePage - 1) * 20;
        if (nextCursor >= this.MOOD_AI_MAX_BUFFERED || (nextCursor >= existing.ranked.length && existing.ranked.length >= this.MOOD_AI_MAX_BUFFERED)) {
          return { fallthrough: true, pool: existing };
        }
      }

      const libPending = typeof veraSearch.libraryState === "function" && (veraSearch.libraryState() === "theirs" || (typeof veraSearch.libraryOnItsWay === "function" && veraSearch.libraryOnItsWay()));
      const moodContextForRank = {
        ...mood,
        name: mood.name || f.mood.name,
        line: mood.line || f.mood.line,
      };
      const runMood = (async () => {
        const [cfg, tvGenres] = await Promise.all([
          veraSearch.config(eff.type),
          eff.type === "all" ? veraSearch.get("genre/tv/list").then((r) => r.genres || [], () => []) : [],
        ]);
        check();
        let stream = effectivePage > 1 ? this.moodPools.get(moodPoolKey) : null;
        if (!stream) {
          const taste = veraRecs.tasteSnapshot(viewer);
          const rules = sources ? sources.buildGateRules(mood, eff, { kids, excludeTmdbKeys: eff.hideWatched ? taste.excludeTmdbKeys : null }) : null;
          const batchSize = aiOn ? await this.moodBatchSize() : 40;
          check();
          const b0 = await this.fetchMoodBatch0(lenses, {
            mood,
            targetSize: batchSize,
            sort: eff.sort,
            reverse: eff.reverse,
            hideWatched: eff.hideWatched,
            excludeTmdbKeys: taste.excludeTmdbKeys,
            kids,
            rules,
            includeExternal: true,
            describe: true,
            eff,
            check,
          });
          const seenKeys = new Set(b0.batch.map((r) => r.key));
          let ordered = b0.batch;
          if (b0.batch.length > 1 && !libPending && allowPersonalRank) {
            ordered = this.rankMoodDeterministic(b0.batch, moodContextForRank, taste);
            if (aiOn) {
              const ranked = await veraAi.rerankMood(
                moodContextForRank,
                ordered,
                taste,
                {
                  viewerId: viewer,
                  stremioId,
                  filterHash: recipeSig,
                  poolSize: batchSize,
                  cache: true,
                  deadline: Date.now() + 6000,
                  priority: true,
                  valid,
                  ...veraRecs.viewerTaste(),
                  kids: kidsAge || 0,
                },
              ).catch(() => ({ list: b0.batch, applied: false }));
              check();
              if (ranked.applied) ordered = ranked.list;
            }
          }
          const baseViewerActive = veraSearch.viewerStillActive();
          const currentKidsAge = () => this._kidsAgeNow();
          stream = {
            ranked: ordered,
            rows: ordered,
            ids: seenKeys,
            seenKeys,
            spill: b0.spill,
            total: b0.rawTotal,
            more: b0.hasMorePages,
            lensState: b0.lensState,
            rules,
            sort: eff.sort,
            reverse: eff.reverse,
            allowPersonalRank,
            exhausted: !b0.spill.length && !b0.hasMorePages,
            batchSize,
            mood: moodContextForRank,
            taste,
            libPending,
            hideWatched: eff.hideWatched,
            kidsAge,
            excludeTmdbKeys: eff.hideWatched ? taste.excludeTmdbKeys : null,
            viewer,
            stremioId,
            filterHash: recipeSig,
            recipeSig,
            aiTag,
            viewerActive: () => baseViewerActive() && currentKidsAge() === kidsAge,
            served: new Map(),
            cursor: 0,
            fallthroughPages: new Map(),
            prefetch: null,
            aborted: false,
          };
          this.moodPools.set(moodPoolKey, stream);
          while (this.moodPools.size > 6) {
            const oldestKey = this.moodPools.keys().next().value;
            const old = this.moodPools.get(oldestKey);
            if (old) old.aborted = true;
            this.moodPools.delete(oldestKey);
          }
          this.warmMoodTitles(ordered, taste, 8);
        }

        const priorBounds = stream.served.get(effectivePage);
        let slice;
        let endIdx;
        if (priorBounds) {
          slice = stream.ranked.slice(priorBounds.start, priorBounds.end);
          endIdx = priorBounds.end;
        } else {
          const prevBounds = effectivePage > 1 ? stream.served.get(effectivePage - 1) : null;
          const startIdx = effectivePage === 1 ? 0 : (prevBounds ? prevBounds.end : Math.max(stream.cursor, (effectivePage - 1) * 20));
          let fills = 0;
          while (startIdx + 20 > stream.ranked.length && !stream.exhausted && stream.ranked.length < this.MOOD_AI_MAX_BUFFERED && fills++ < 4) {
            if (!stream.prefetch) this.startMoodPrefetch(stream, moodPoolKey);
            if (!stream.prefetch) break;
            await stream.prefetch;
            check();
          }
          slice = stream.ranked.slice(startIdx, startIdx + 20);
          endIdx = startIdx + slice.length;
          stream.served.set(effectivePage, { start: startIdx, end: endIdx });
          if (endIdx > stream.cursor) stream.cursor = endIdx;
        }

        const remainingBuffered = Math.max(0, stream.ranked.length - endIdx);
        const prefetchLead = stream.batchSize > 40 && stream.ranked.length >= 60 ? 40 : 20;
        if (effectivePage >= 2 && remainingBuffered <= prefetchLead && !stream.exhausted && stream.ranked.length < this.MOOD_AI_MAX_BUFFERED) {
          this.startMoodPrefetch(stream, moodPoolKey);
        }

        const hasMoreInStream = endIdx < stream.ranked.length || !stream.exhausted;
        s.total = stream.total;
        s.more = hasMoreInStream;
        const resolvedItems = await resolveRows(slice, cfg, tvGenres);
        // Second-pass IMDb-aware tag warming joined by (media, tmdbId), NEVER by compacted array index!
        if (Array.isArray(resolvedItems) && resolvedItems.length) {
          const resolvedMap = new Map();
          for (const it of resolvedItems) {
            if (!it || !/^tt\d+$/.test(it.id || "")) continue;
            const m = it.type === "movie" ? "movie" : "tv";
            if (Number(it.tmdbId) > 0) {
              resolvedMap.set(`${m}:${Number(it.tmdbId)}`, it.id);
            }
          }
          if (resolvedMap.size) this.warmMoodTitles(slice, null, 8, resolvedMap);
        }
        return resolvedItems;
      })();

      runMood.then((doneItems) => { s.items = doneItems; s.pending = false; }, (e) => { s.error = e; s.pending = false; });
      if (request) return { handled: true, result: veraSearch.browseResult(s) };
      const items = await runMood;
      check();
      return { handled: true, items, more: s.more, total: s.total, recipeSig };
    },

    // Pinned Mood Rows on Home (v2): recipe-sig-aware flightKey & cache key, shared 14 s deadline
    // propagated through retrieval/IMDb/AI/veraKeep, and fail-closed kids gating on BOTH fresh & cached rows.
    async moodRows() {
      const cur = host.viewer.current();
      const vid = cur ? cur.id : null;
      const sid = (cur && cur.stremioId) || null;
      const kidsAge = this._kidsAgeNow();
      const kids = kidsAge > 0;
      const startAllowAdult = this._adultContentOn();
      const st = this.moodsState();
      if (!st.pinnedHome.length || !host.apiKey("tmdbKey")) return { viewer: vid, rows: [], partial: false };
      const aiTag = this._aiRerankOn() && typeof veraAi.cacheTag === "function" ? veraAi.cacheTag() : "";
      const libPending = typeof veraSearch.libraryState === "function" && (veraSearch.libraryState() === "theirs" || (typeof veraSearch.libraryOnItsWay === "function" && veraSearch.libraryOnItsWay()));
      const rawSt0 = this.readMoodsRaw();
      const pinSig = st.pinnedHome.map((id) => {
        const cfg = (st.pinnedConfig && st.pinnedConfig[id]) || {};
        const m = this.moodById(id, rawSt0, kids);
        const rsig = m ? this.moodRecipeSig(m, { type: cfg.type || m.type || "all", sort: cfg.sort || "popular", mood: { rankForYou: true }, kids: kidsAge || 0 }) : "";
        return `${id}:${cfg.type || ""}:${cfg.sort || "popular"}:${rsig}`;
      }).join(",");
      const kSuffix = kids ? `:k${kidsAge}` : "";
      const flightKey = `${vid || "anon"}:${sid || ""}:${pinSig}:${aiTag}${kSuffix}:${startAllowAdult ? "ad" : "no"}:${libPending ? "pend" : "ok"}`;
      if (this.moodRowsInFlight.has(flightKey)) return this.moodRowsInFlight.get(flightKey);
      let selfTask = null;
      const stillActive = () => {
        if (selfTask && this.moodRowsInFlight.get(flightKey) !== selfTask) return false;
        const nowCur = host.viewer.current();
        if (!nowCur) return true;
        const nowKidsAge = this._kidsAgeNow();
        return (!vid || nowCur.id === vid) && (nowCur.stremioId || null) === sid && nowKidsAge === kidsAge && this._adultContentOn() === startAllowAdult;
      };
      const taste = veraRecs.tasteSnapshot(vid);
      const budgetUntil = Date.now() + 14000;

      // Fail-closed veraKeep helper raced strictly against shared budgetUntil
      const keepChecked = async (list) => {
        if (!Array.isArray(list) || !list.length) return { items: [], timedOut: false };
        if (!host.hasKeep()) {
          // Fail closed in kids mode if veraKeep is unavailable!
          return { items: kids ? [] : list, timedOut: false };
        }
        const onTimeout = () => ({
          items: kids ? [] : list.filter((item) => !host.viewer.isHidden(item.type, item.id)),
          timedOut: true,
        });
        const rem = budgetUntil - Date.now();
        if (rem <= 50) return onTimeout();
        let timer = null;
        try {
          const raced = await Promise.race([
            Promise.resolve(host.keep(list)).then((kept) => ({ ok: true, items: Array.isArray(kept) ? kept : [] })),
            new Promise((resolve) => { timer = setTimeout(() => resolve({ ok: false, timedOut: true }), rem); }),
          ]);
          if (raced && raced.ok) return { items: raced.items, timedOut: false };
          return onTimeout();
        } catch (_) {
          return onTimeout();
        } finally {
          if (timer) clearTimeout(timer);
        }
      };

      const task = (async () => {
        const rows = [];
        let partial = false;
        let cachedAny = false;
        let builtUncached = false;
        const claimed = new Set();
        if (typeof veraRecs.activeBillboardIds === "function") {
          const bb = veraRecs.activeBillboardIds();
          if (bb) for (const id of bb) if (id) claimed.add(id);
        }
        if (!kids && typeof veraRecs.cachedForYouIds === "function") {
          const fy = veraRecs.cachedForYouIds(vid, sid);
          if (fy && fy.all) for (const id of fy.all) if (id) claimed.add(id);
        }
        let diskImdb = null;
        const lookupImdb = (key) => {
          const mem = veraSearch.imdbMem && veraSearch.imdbMem[key];
          if (/^tt\d+$/.test(mem || "")) return mem;
          if (!diskImdb) {
            diskImdb = host.storage.get("searchImdb", null) || {};
          }
          const hit = diskImdb[key];
          return /^tt\d+$/.test(hit || "") ? hit : null;
        };
        const itemIdOf = (item) => {
          if (!item || typeof item !== "object") return "";
          const rawId = typeof item.id === "string" ? item.id : (typeof item._id === "string" ? item._id : "");
          if (/^tt\d+$/.test(rawId)) return rawId;
          let tid = item.tmdbId != null && /^\d+$/.test(String(item.tmdbId)) ? String(item.tmdbId) : null;
          let media = item.type === "movie" ? "movie" : (item.type === "series" || item.type === "tv" ? "tv" : null);
          if (!tid && rawId) {
            const m = /^tmdb:(?:(movie|tv|series):)?(\d+)$/.exec(rawId);
            if (m) {
              if (!media && m[1]) media = m[1] === "movie" ? "movie" : "tv";
              tid = m[2];
            }
          }
          if (tid) {
            const mapped = media
              ? lookupImdb(`${media}:${tid}`)
              : (lookupImdb(`movie:${tid}`) || lookupImdb(`tv:${tid}`));
            if (mapped) return mapped;
          }
          return rawId || (tid ? `tmdb:${tid}` : "");
        };

        for (const moodId of st.pinnedHome) {
          if (!stillActive()) return { viewer: vid, rows: [], partial: false };
          const rawSt = this.readMoodsRaw();
          const mood = this.moodById(moodId, rawSt, kids);
          if (!mood) continue;
          const pinCfg = (st.pinnedConfig && st.pinnedConfig[moodId]) || { type: null, sort: "popular" };
          const filter = this.moodToFilter(mood, pinCfg.type, pinCfg.sort, true, kids);
          const eff = { type: filter.type, sort: filter.sort, reverse: false, hideWatched: true,
            unreleased: false, kids: kidsAge || 0, mood: filter.base.mood };
          const recipeSig = this.moodRecipeSig(mood, eff);
          const cacheKey = `${vid || "anon"}:${sid || ""}:${moodId}:${filter.type}:${filter.sort}:${recipeSig}:${aiTag}${kSuffix}`;
          let items = null;
          let fromCache = false;
          if (typeof veraAi !== "undefined") {
            const cache = veraAi.readStore("vera.moodRowCache", 1);
            const hit = cache.items[cacheKey];
            if (hit && Array.isArray(hit.items) && hit.items.length && Date.now() - Number(hit.at || 0) <= this.MOOD_ROW_TTL) {
              items = hit.items;
              fromCache = true;
            }
          }
          if (!items) {
            builtUncached = true;
            const fetchDeadline = Math.min(budgetUntil - 1000, Date.now() + 5500);
            if ((rows.length > 0 && Date.now() >= budgetUntil - 3500) || fetchDeadline <= Date.now() + 100) {
              partial = cachedAny || libPending || partial;
              break;
            }
            const homeLenses = sources ? sources.moodToLenses(mood, eff, kids) : [];
            const rules = sources ? sources.buildGateRules(mood, eff, { kids, excludeTmdbKeys: taste.excludeTmdbKeys }) : null;
            const b0 = await this.fetchMoodBatch0(homeLenses, {
              mood,
              targetSize: 40,
              sort: eff.sort,
              hideWatched: true,
              excludeTmdbKeys: taste.excludeTmdbKeys,
              kids,
              rules,
              includeExternal: true,
              cacheOnlyAnilist: true,
              eff,
              deadline: fetchDeadline,
              check: () => { if (!stillActive()) throw new Error("viewer changed"); },
            }).catch(() => ({ batch: [], timedOut: true }));
            if (!stillActive()) return { viewer: vid, rows: [], partial: false };
            if (b0 && b0.timedOut) partial = true;
            let raw = ((b0 && b0.batch) || []).filter((r) => r && r.t && r.t.poster_path);
            let aiFailed = !!(b0 && b0.timedOut);
            if (raw.length > 1 && !libPending && Date.now() < budgetUntil - 500) {
              raw = this.rankMoodDeterministic(raw, mood, taste);
              if (this._aiRerankOn()) {
                const aiDeadline = Math.min(Date.now() + 6000, budgetUntil - 400);
                const ranked = await withDeadline(
                  veraAi.rerankMood(
                    mood,
                    raw,
                    taste,
                    {
                      viewerId: vid,
                      stremioId: sid,
                      filterHash: recipeSig,
                      poolSize: 40,
                      cache: true,
                      deadline: aiDeadline,
                      priority: false,
                      valid: stillActive,
                      ...veraRecs.viewerTaste(),
                      kids: kidsAge || 0,
                    },
                  ),
                  aiDeadline,
                  { list: raw, applied: false, aiFailed: true },
                );
                if (!stillActive()) return { viewer: vid, rows: [], partial: false };
                if (ranked?.applied) raw = ranked.list;
                if (!ranked || ranked.aiFailed) aiFailed = true;
              }
            }
            const top = raw.slice(0, 28);
            const imdbUntil = Math.min(budgetUntil - 200, Date.now() + (rows.length === 0 ? 4000 : 2500));
            const withinBudget = () => stillActive() && Date.now() < imdbUntil;
            const resolvedMap = new Map();
            let imdbTimedOut = false;
            const resolved = await Promise.all(top.map(async ({ t, media, lensId, minVotes }) => {
              const id = await withDeadline(veraSearch.imdb(media, t.id, withinBudget), imdbUntil, null);
              if (!id) {
                if (Date.now() >= imdbUntil - 20) imdbTimedOut = true;
                return null;
              }
              if (taste && taste.dismissedImdbIds && taste.dismissedImdbIds.has(id)) return null;
              resolvedMap.set(`${media}:${t.id}`, id);
              return {
                id,
                tmdbId: Number(t.id),
                type: media === "movie" ? "movie" : "series",
                name: t.title || t.name || "",
                poster: tmdbImageUrl(t.poster_path, "w342"),
                year: (t.release_date || t.first_air_date || "").slice(0, 4),
                date: String(t.release_date || t.first_air_date || ""),
                lang: String(t.original_language || ""),
                genreIds: Array.isArray(t.genre_ids) ? t.genre_ids.map(Number).filter((n) => Number.isInteger(n) && n > 0).slice(0, 5) : [],
                kwOk: true,
                lensId,
                minVotes,
                voteAverage: t.vote_average ?? null,
                voteCount: t.vote_count ?? null,
              };
            }));
            if (!stillActive()) return { viewer: vid, rows: [], partial: false };
            if (imdbTimedOut) partial = true;
            const seen = new Set();
            items = [];
            for (const x of resolved) {
              if (!x) continue;
              const k = `${x.type}:${x.id}`;
              if (seen.has(k)) continue;
              seen.add(k);
              items.push(x);
            }
            if (items.length) {
              const kept = await keepChecked(items);
              if (!stillActive()) return { viewer: vid, rows: [], partial: false };
              items = kept.items;
              if (kept.timedOut) { partial = true; aiFailed = true; }
            }
            if (items.length && typeof veraAi !== "undefined" && !libPending && !aiFailed && !imdbTimedOut) {
              const curTag = this._aiRerankOn() && typeof veraAi.cacheTag === "function" ? veraAi.cacheTag() : "";
              if (stillActive() && curTag === aiTag) {
                const latest = veraAi.readStore("vera.moodRowCache", 1);
                latest.items[cacheKey] = { at: Date.now(), items: items.slice(0, 28) };
                veraAi.writeStore("vera.moodRowCache", latest, this.MOOD_ROW_MAX, this.MOOD_ROW_TTL);
                cachedAny = true;
              }
            }
            this.warmMoodTitles(raw, taste, 6, resolvedMap);
          } else if (items.length) {
            // Re-run unified fail-closed candidateEligible + veraKeep on cached rows too (H2/H5 fix)
            if (sources) {
              const cacheRules = sources.buildGateRules(mood, eff, { kids, excludeTmdbKeys: taste.excludeTmdbKeys });
              items = items.filter((x) => {
                if (!x) return false;
                const media = x.type === "movie" ? "movie" : "tv";
                const rawDate = x.date || (x.year ? `${x.year}-01-01` : "");
                const synthetic = {
                  key: `${media}:${x.tmdbId || x.id}`,
                  media,
                  source: x.kwOk ? "discover" : "cache",
                  kwAuthoritative: !!x.kwOk,
                  lensId: x.lensId,
                  minVotes: x.minVotes,
                  legacyCache: !Object.hasOwn(x, "voteAverage") || !Object.hasOwn(x, "voteCount"),
                  t: {
                    id: Number(x.tmdbId) || 1,
                    vote_average: x.voteAverage,
                    vote_count: x.voteCount,
                    title: x.name || "",
                    name: x.name || "",
                    ...(rawDate ? (media === "movie" ? { release_date: rawDate } : { first_air_date: rawDate }) : {}),
                    ...(x.lang ? { original_language: x.lang } : {}),
                    genre_ids: Array.isArray(x.genreIds) ? x.genreIds : (Array.isArray(x.genre_ids) ? x.genre_ids : []),
                  },
                };
                // For legacy cache entries missing lang/date (already matched by recipeSig cache key), skip lang/decade re-check
                const rowRules = (x.lang || !cacheRules.languages.length) && (rawDate || !cacheRules.decades.length)
                  ? cacheRules
                  : { ...cacheRules, languages: x.lang ? cacheRules.languages : [], decades: rawDate ? cacheRules.decades : [] };
                return sources.candidateEligible(synthetic, rowRules);
              });
            }
            const kept = await keepChecked(items);
            if (!stillActive()) return { viewer: vid, rows: [], partial: false };
            items = kept.items;
            if (kept.timedOut) partial = true;
          }
          if (items && items.length && taste && taste.dismissedImdbIds && taste.dismissedImdbIds.size) {
            items = items.filter((x) => !taste.dismissedImdbIds.has(itemIdOf(x)));
          }
          if (items && items.length) {
            const ordered = typeof veraRecs.demoteCrossRow === "function" && claimed.size
              ? veraRecs.demoteCrossRow(items, claimed, itemIdOf)
              : items;
            const out = ordered.slice(0, 20);
            for (const x of out.slice(0, 15)) {
              const id = itemIdOf(x);
              if (id) claimed.add(id);
            }
            rows.push({
              id: mood.id,
              name: mood.name,
              line: mood.line || mood.name,
              light: mood.light || "#9ad5ca",
              recipeSig,
              filter,
              items: out,
            });
          } else if (fromCache && kids) {
            partial = true;
          }
        }
        if (libPending && builtUncached) partial = true;
        return { viewer: vid, rows, partial };
      })().finally(() => {
        if (this.moodRowsInFlight.get(flightKey) === task) this.moodRowsInFlight.delete(flightKey);
      });
      selfTask = task;
      this.moodRowsInFlight.set(flightKey, task);
      return task;
    },
  };
}
