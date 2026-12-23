// Vera: franchise & collection resolution for More Like This (extracted from more-like.js).
// Pure 1:1 CollectionSpec.lean windowing/merging plus catalog, TheTVDB v4 (via shared tvdb adapter),
// and AniList (via shared anilist adapter with rate budget & 429 cooldown) franchise loaders.
import { resolveHost, isAdultMetaRow } from "../host.js";
import { tmdbImageUrl } from "../providers/tmdb-img.js";
import { createAnilistClient } from "../providers/anilist.js";
import { createTvdbClient } from "../providers/tvdb.js";

export function createMoreLikeCollections(deps = {}) {
  const host = resolveHost(deps.host);
  const veraSearch = deps.search;
  const veraTags = deps.tags;
  const veraCatalog = deps.catalog;
  const anilist = deps.anilist || (veraTags && veraTags.anilist) || createAnilistClient({ host });
  const tvdb = deps.tvdb || (veraTags && veraTags.tvdb) || createTvdbClient({ host });

  const TVDB_EDITORIAL_RE = /\b(thetvdb|awards?|emmys?|oscars?|academy\s+awards?|golden\s+globes?|bafta|critics|(?:best|worst|greatest)\s+(?:of|shows?|series|movies?|films?|tv|episodes?)|top\s+\d+|winners?|nominees?|nominated|originals?|favorites?|favourites?|watchlist|must[\s-]?watch|trending|popular|featured|recommended|coming\s+soon|new\s+releases?|classics?|hall\s+of\s+fame|staff\s+picks?|editor'?s?\s+picks?|century|decade|\d{4}\s+in\s+(tv|film|television|movies)|box\s+office|highest[\s-]?grossing|streaming\s+on|studios)\b/i;
  const ANILIST_REL_TYPES = new Set(["PREQUEL", "SEQUEL", "SIDE_STORY", "SPIN_OFF", "PARENT", "ALTERNATIVE", "SUMMARY"]);
  const ANILIST_FORMATS = new Set(["TV", "TV_SHORT", "MOVIE", "OVA", "ONA"]);

  function normalizeReleaseDate(raw) {
    const s = String(raw || "").trim();
    if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
    if (/^\d{4}-\d{2}$/.test(s)) return s;
    if (/^\d{4}$/.test(s)) return s;
    return null;
  }

  function parseDateNum(raw) {
    const s = normalizeReleaseDate(raw);
    if (!s) return null;
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return Number(s.replace(/-/g, ""));
    if (/^\d{4}-\d{2}$/.test(s)) return Number(s.replace(/-/g, "")) * 100 + 99;
    return Number(s) * 10000 + 9999;
  }

  function chronoCompare(a, b) {
    const da = parseDateNum(a.releaseDate);
    const db = parseDateNum(b.releaseDate);
    if (da != null && db != null) {
      if (da !== db) return da - db;
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    }
    if (da != null) return -1;
    if (db != null) return 1;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  }

  function colNormTitle(s) {
    return String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  }

  function preferMorePreciseDate(tmdbDate, tvdbDate) {
    const t = normalizeReleaseDate(tmdbDate);
    const v = normalizeReleaseDate(tvdbDate);
    if (t && v) return t.length >= v.length ? t : v;
    return t || v || null;
  }

  // 1:1 with Vera.Collection.selectWindow (CollectionSpec.lean)
  function selectWindow(maxItems, sorted, isCurrentFn, isUpcomingFn, isExtraPinnedFn = null) {
    if (!Array.isArray(sorted) || sorted.length <= maxItems) return sorted || [];
    const extraFn = typeof isExtraPinnedFn === "function" ? isExtraPinnedFn : () => false;
    const isPinned = (x) => !!(isCurrentFn(x) || isUpcomingFn(x) || extraFn(x));
    const pinned = sorted.filter(isPinned);
    let curIdx = sorted.findIndex(isCurrentFn);
    if (curIdx < 0) curIdx = sorted.length - 1;
    const byDist = (a, b) => {
      const da = Math.abs(a - curIdx);
      const db = Math.abs(b - curIdx);
      return da !== db ? da - db : a - b;
    };
    if (pinned.length >= maxItems) {
      const cur = pinned.filter(isCurrentFn);
      const ups = pinned.filter((x) => !isCurrentFn(x) && isUpcomingFn(x));
      const keepUps = new Set(ups.slice(0, Math.max(0, maxItems - cur.length)));
      const extraBudget = Math.max(0, maxItems - cur.length - keepUps.size);
      const extraIdxs = [];
      for (let i = 0; i < sorted.length; i++) {
        if (!isCurrentFn(sorted[i]) && !isUpcomingFn(sorted[i]) && extraFn(sorted[i])) extraIdxs.push(i);
      }
      extraIdxs.sort(byDist);
      const keepExtraIdxs = new Set(extraIdxs.slice(0, extraBudget));
      return sorted.filter((x, i) => isCurrentFn(x) || keepUps.has(x) || keepExtraIdxs.has(i));
    }
    const budget = maxItems - pinned.length;
    const unpinnedIdxs = [];
    for (let i = 0; i < sorted.length; i++) {
      if (!isPinned(sorted[i])) unpinnedIdxs.push(i);
    }
    unpinnedIdxs.sort(byDist);
    const keepIdxs = new Set(unpinnedIdxs.slice(0, budget));
    return sorted.filter((x, i) => isPinned(x) || keepIdxs.has(i));
  }

  function makeTimeoutSignal(ms) {
    if (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function") return AbortSignal.timeout(ms);
    if (typeof AbortController !== "undefined") {
      const ac = new AbortController();
      const t = setTimeout(() => ac.abort(), ms);
      if (t && typeof t.unref === "function") t.unref();
      return ac.signal;
    }
    return undefined;
  }

  return {
    COLLECTION_DEADLINE: 5500,
    COLLECTION_ENRICH_DEADLINE: 1500,
    COLLECTION_MAX_ITEMS: 24,
    COLLECTION_RAW_MAX_ITEMS: 40,
    TVDB_LIST_MAX_ENTITIES: 40,
    TVDB_LIST_CANDIDATES_MAX: 8,
    NON_NARRATIVE_GENRES: new Set([99, 10763, 10764, 10767]),

    normalizeReleaseDate,
    parseDateNum,
    chronoCompare,
    selectWindow,
    preferMorePreciseDate,

    // 1:1 with Vera.Collection.isTvdbEditorialList / pickTightestTvdbList (CollectionSpec.lean)
    isTvdbEditorialList(list) {
      if (!list || !list.name) return true;
      if (TVDB_EDITORIAL_RE.test(String(list.name))) return true;
      const tags = Array.isArray(list.tags) ? list.tags : [];
      for (const t of tags) {
        const tn = String((t && (t.name || t.tagName)) || "");
        if (/\b(award|emmy|oscar|editorial|network|studios?|year|decade)\b/i.test(tn)) return true;
      }
      return false;
    },

    tvdbNamedFranchiseTier(list, currentTitle) {
      if (!list || list.isOfficial === true || !list.name || this.isTvdbEditorialList(list)) return 0;
      const norm = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().replace(/^the\s+/, "");
      const rawTitle = String(currentTitle || "").trim();
      const bases = [norm(rawTitle), rawTitle.includes(":") ? norm(rawTitle.split(":")[0]) : ""]
        .filter((b, i, a) => b.length >= 4 && a.indexOf(b) === i);
      if (!bases.length) return 0;
      const ln = norm(list.name);
      if (bases.some((b) => ln === `${b} franchise` || ln === `${b} universe` || ln === `${b} collection`)) return 2;
      if (/\b(franchise|universe|collection)\b/.test(ln)) {
        const strippedStr = ln.replace(/\b(franchise|universe|collection)\b/g, " ").replace(/\s+/g, " ").trim();
        if (strippedStr.length >= 6 && strippedStr.includes(" ") && bases.some((b) => b.startsWith(`${strippedStr} `))) return 2;
        const stop = new Set(["the", "of", "and", "in", "for", "with", "series", "show", "shows", "movies", "films"]);
        const sigWords = (s) => s.split(" ").filter((w) => w.length >= 3 && !stop.has(w));
        const stripped = sigWords(strippedStr);
        if (stripped.length >= 2) {
          for (const b of bases) {
            const bSet = new Set(sigWords(b));
            if (stripped.every((w) => bSet.has(w))) return 2;
          }
        }
      }
      if (bases.some((b) => ln === b)) return 1;
      if (ln.length >= 6 && ln.includes(" ") && bases.some((b) => b.startsWith(`${ln} `))) return 1;
      return 0;
    },

    isTvdbNamedFranchiseFallback(list, currentTitle) {
      return this.tvdbNamedFranchiseTier(list, currentTitle) > 0;
    },

    pickTightestTvdbList(lists) {
      let best = null;
      for (const l of lists || []) {
        if (!l || l.isOfficial !== true || this.isTvdbEditorialList(l)) continue;
        const count = Number(l.entityCount) || 0;
        if (count < 2 || count > this.TVDB_LIST_MAX_ENTITIES) continue;
        if (!best || count < best.entityCount || (count === best.entityCount && Number(l.id) < Number(best.id))) {
          best = l;
        }
      }
      return best;
    },

    pickTvdbList(lists, currentTitle = "") {
      const official = this.pickTightestTvdbList(lists);
      if (official) return official;
      for (const wantTier of [2, 1]) {
        let best = null;
        for (const l of lists || []) {
          if (!l || this.tvdbNamedFranchiseTier(l, currentTitle) !== wantTier) continue;
          const count = Number(l.entityCount) || 0;
          if (count < 2 || count > this.COLLECTION_MAX_ITEMS) continue;
          if (!best || count < best.entityCount || (count === best.entityCount && Number(l.id) < Number(best.id))) {
            best = l;
          }
        }
        if (best) return best;
      }
      return null;
    },

    // 1:1 with Vera.Collection.buildCollection / buildCollectionWithCurrent (CollectionSpec.lean)
    buildCollection(name, currentType, currentId, today, rawEntries, maxItems = this.COLLECTION_MAX_ITEMS, isExtraPinned = null, opts = null) {
      const cleanName = String(name || "").trim();
      if (!cleanName || !Array.isArray(rawEntries)) return null;
      const seen = new Set();
      const items = [];
      for (const e of rawEntries) {
        if (!e) continue;
        const id = String(e.id || "").trim();
        const type = e.type === "series" ? "series" : e.type === "movie" ? "movie" : null;
        if (!/^tt\d+$/.test(id) || !type) continue;
        const key = `${type}:${id}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const releaseDate = normalizeReleaseDate(e.releaseDate);
        const year = (e.year && /^\d{4}$/.test(String(e.year).slice(0, 4)) ? String(e.year).slice(0, 4) : null) ||
          (releaseDate ? releaseDate.slice(0, 4) : null);
        items.push({
          id,
          type,
          name: String(e.name || ""),
          year,
          releaseDate,
          poster: typeof e.poster === "string" && e.poster.startsWith("https://") ? e.poster : null,
          current: type === currentType && id === currentId,
          upcoming: !!(releaseDate && releaseDate.length === 10 && releaseDate > today),
          ...(isAdultMetaRow(e) ? { adult: true } : {}),
        });
      }
      items.sort(chronoCompare);
      const windowed = selectWindow(maxItems, items, (x) => x.current, (x) => x.upcoming, isExtraPinned);
      if (windowed.length < 2) return null;
      if (opts && opts.requireCurrent && !windowed.some((x) => x.current)) return null;
      const out = { name: cleanName, items: windowed };
      if (typeof isExtraPinned === "function" && maxItems > this.COLLECTION_MAX_ITEMS) {
        const pinnedKeys = new Set();
        for (const item of windowed) {
          if (isExtraPinned(item)) pinnedKeys.add(`${item.type}:${item.id}`);
        }
        if (pinnedKeys.size) out._pinnedKeys = pinnedKeys;
      }
      return out;
    },

    collectionBaseName(name) {
      const norm = String(name || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().replace(/^the\s+/, "");
      const base = norm.replace(/(?:\s+(?:franchise|collection|universe|trilogy|saga|series))+$/, "").trim();
      return base.length >= 4 ? base : "";
    },

    stripCollectionSuffix(name) {
      return String(name || "").trim().replace(/(?:\s+(?:franchise|collection|universe|trilogy|saga|series))+$/i, "").trim();
    },

    // 1:1 with Vera.Collection.pickAnchorSeries (CollectionSpec.lean)
    pickAnchorSeries(col) {
      if (!col || !Array.isArray(col.items)) return null;
      return col.items.find((x) => x && x.type === "series") || null;
    },

    // 1:1 with Vera.Collection.adoptAnchorTvdbCollection (CollectionSpec.lean)
    adoptAnchorTvdbCollection(anchorCol, anchorId, fallbackName, currentEntry, extras, currentId, today, maxItems = this.COLLECTION_MAX_ITEMS) {
      const standalone = this.buildCollection(fallbackName, "series", currentId, today, [currentEntry, ...(extras || [])], maxItems);
      if (!anchorCol || !Array.isArray(anchorCol.items)) return standalone;
      const hasAnchor = anchorCol.items.some((x) => x && x.type === "series" && x.id === anchorId);
      if (!hasAnchor) return standalone;
      const anchorEntries = anchorCol.items.map((it) => ({
        id: it.id,
        type: it.type,
        name: it.name,
        year: it.year || null,
        releaseDate: it.releaseDate || null,
        poster: it.poster || null,
        ...(isAdultMetaRow(it) ? { adult: true } : {}),
      }));
      return this.buildCollection(
        anchorCol.name,
        "series",
        currentId,
        today,
        [...anchorEntries, currentEntry, ...(extras || [])],
        maxItems,
      ) || standalone;
    },

    // 1:1 with Vera.Collection.seriesCreditEligible (CollectionSpec.lean)
    seriesCreditEligible(job, episodeCount, curGenres, candGenres, sameExactTitle) {
      const curList = Array.isArray(curGenres) ? curGenres : [];
      const candList = Array.isArray(candGenres) ? candGenres : [];
      const curNonNarrative = curList.some((g) => this.NON_NARRATIVE_GENRES.has(g));
      const candNonNarrative = candList.some((g) => this.NON_NARRATIVE_GENRES.has(g));
      if (candNonNarrative && !curNonNarrative) return false;
      if (job === "Creator") return true;
      if ((job === "Executive Producer" || job === "Writer") && (episodeCount == null || Number(episodeCount) >= 2)) return true;
      if (job === "Original Series Creator") {
        const candHasGenres = candList.length > 0;
        const curAnimated = curList.includes(16);
        const candAnimated = candList.includes(16);
        return (!candHasGenres || candAnimated === curAnimated) && !sameExactTitle;
      }
      return false;
    },

    // 1:1 with Vera.Collection.stemMatches (CollectionSpec.lean): symmetric exact or multi-word whole-word prefix match.
    stemMatches(a, b) {
      if (!a || !b) return false;
      if (a === b) return true;
      const isMultiPrefix = (pref, full) => pref.length >= 6 && pref.includes(" ") && full.startsWith(`${pref} `);
      return isMultiPrefix(a, b) || isMultiPrefix(b, a);
    },

    // 1:1 with Vera.Collection.mergeMovieCollections (CollectionSpec.lean)
    mergeMovieCollections(tmdbCol, tvdbOfficialCol, currentType, currentId, today, maxItems = this.COLLECTION_MAX_ITEMS) {
      if (!tvdbOfficialCol) return tmdbCol || null;
      if (!tmdbCol) return tvdbOfficialCol;
      const tvdbKeys = new Set((tvdbOfficialCol.items || []).map((x) => `${x.type}:${x.id}`));
      const sharesOther = (tmdbCol.items || []).some((x) => x.id !== currentId && tvdbKeys.has(`${x.type}:${x.id}`));
      const tmdbBase = this.collectionBaseName(tmdbCol.name);
      const tvdbBase = this.collectionBaseName(tvdbOfficialCol.name);
      const nameMatches = !!(tmdbBase && tmdbBase === tvdbBase);
      if (!sharesOther && !nameMatches) return tmdbCol;
      const tmdbByKey = new Map((tmdbCol.items || []).map((x) => [`${x.type}:${x.id}`, x]));
      const combined = [];
      for (const it of tvdbOfficialCol.items || []) {
        const tm = tmdbByKey.get(`${it.type}:${it.id}`);
        const bestDate = preferMorePreciseDate(tm && tm.releaseDate, it.releaseDate);
        combined.push({
          id: it.id,
          type: it.type,
          name: (tm && tm.name) || it.name,
          year: (bestDate && bestDate.slice(0, 4)) || (tm && tm.year) || it.year || null,
          releaseDate: bestDate,
          poster: (tm && tm.poster) || it.poster || null,
          ...((isAdultMetaRow(it) || (tm && isAdultMetaRow(tm))) ? { adult: true } : {}),
        });
      }
      for (const tm of tmdbCol.items || []) {
        if (!tvdbKeys.has(`${tm.type}:${tm.id}`)) {
          combined.push({
            id: tm.id,
            type: tm.type,
            name: tm.name,
            year: tm.year || null,
            releaseDate: tm.releaseDate || null,
            poster: tm.poster || null,
            ...(isAdultMetaRow(tm) ? { adult: true } : {}),
          });
        }
      }
      return this.buildCollection(
        tvdbOfficialCol.name,
        currentType,
        currentId,
        today,
        combined,
        maxItems,
        (x) => tmdbByKey.has(`${x.type}:${x.id}`),
      ) || tmdbCol;
    },

    // 1:1 with Vera.Collection.filterAndWindowCollection (CollectionSpec.lean Theorems 27-28)
    filterCollectionForViewer(col, keptItems, maxItems = this.COLLECTION_MAX_ITEMS) {
      if (!col || !Array.isArray(col.items) || !Array.isArray(keptItems)) return null;
      const keptKeys = new Set(keptItems.map((x) => x && `${x.type}:${x.id}`).filter(Boolean));
      const kept = col.items.filter((x) => keptKeys.has(`${x.type}:${x.id}`));
      const pinnedKeys = col._pinnedKeys instanceof Set && col._pinnedKeys.size ? col._pinnedKeys : null;
      const items = selectWindow(
        maxItems,
        kept,
        (x) => !!x.current,
        (x) => !!x.upcoming,
        pinnedKeys ? (x) => pinnedKeys.has(`${x.type}:${x.id}`) : null,
      );
      if (items.length < 2) return null;
      return { name: col.name, items };
    },

    previewCollectionWindow(col, maxItems = this.COLLECTION_MAX_ITEMS) {
      if (!col || !Array.isArray(col.items)) return [];
      const pinnedKeys = col._pinnedKeys instanceof Set && col._pinnedKeys.size ? col._pinnedKeys : null;
      return selectWindow(
        maxItems,
        col.items,
        (x) => !!x.current,
        (x) => !!x.upcoming,
        pinnedKeys ? (x) => pinnedKeys.has(`${x.type}:${x.id}`) : null,
      );
    },

    // 1:1 with Vera.Collection.excludeFromMoreLike (CollectionSpec.lean)
    excludeFromMoreLike(col, currentId, list) {
      const blocked = new Set();
      if (currentId) blocked.add(String(currentId));
      if (col && Array.isArray(col.items)) {
        for (const item of col.items) if (item && item.id) blocked.add(String(item.id));
      }
      return (list || []).filter((x) => x && x.id && !blocked.has(String(x.id)));
    },

    // Precomputed canonical D1/R2 franchise lookup (`GET /v1/franchise/:imdbId`), ~50 ms with zero TVDB key.
    async catalogFranchiseCollection(type, imdbId, today, valid, until, opts = null) {
      if (!veraCatalog || typeof veraCatalog.fetchFranchise !== "function" || !/^tt\d+$/.test(imdbId || "")) {
        return { collection: null, tmdbIds: new Set(), tmdbByImdb: new Map(), fromCatalog: false, complete: true };
      }
      const waitMs = Math.min(2000, Math.max(0, until - Date.now()));
      if (!valid() || waitMs < 250) {
        return { collection: null, tmdbIds: new Set(), tmdbByImdb: new Map(), fromCatalog: false, complete: false };
      }
      let catFailed = false;
      const data = await veraCatalog.fetchFranchise(imdbId, {
        ...(opts && typeof opts.includeAdult === "boolean" ? { includeAdult: opts.includeAdult } : {}),
        timeoutMs: waitMs,
        onFailure: () => { catFailed = true; },
      }).catch(() => ((catFailed = true), null));
      if (!valid()) return { collection: null, tmdbIds: new Set(), tmdbByImdb: new Map(), fromCatalog: false, complete: false };
      if (!data || !data.name || !Array.isArray(data.items) || data.items.length < 2) {
        return { collection: null, tmdbIds: new Set(), tmdbByImdb: new Map(), fromCatalog: false, complete: !catFailed };
      }
      const tmdbIds = new Set();
      const tmdbByImdb = new Map();
      const tmdbColByKey = new Map();
      const raw = [];
      let curTmdbCol = null;
      for (const it of data.items) {
        if (!it) continue;
        const iid = String(it.imdbId || it.id || "").trim();
        if (!/^tt\d+$/.test(iid)) continue;
        const itType = it.type === "movie" || it.media === "movie" ? "movie" : "series";
        const tid = Number(it.tmdbId) || 0;
        if (itType === type && tid > 0) {
          tmdbIds.add(tid);
          tmdbByImdb.set(iid, tid);
        }
        if (typeof it.tmdbCol === "string" && it.tmdbCol.trim()) {
          const tc = it.tmdbCol.trim();
          tmdbColByKey.set(`${itType}:${iid}`, tc);
          if (itType === type && iid === imdbId) curTmdbCol = tc;
        }
        const includeAdult = opts && typeof opts.includeAdult === "boolean"
          ? opts.includeAdult
          : !!(host.viewer.allowAdult && host.viewer.allowAdult());
        const itAdult = isAdultMetaRow(it);
        if (itAdult && !includeAdult && !(itType === type && iid === imdbId)) continue;
        const poster = tmdbImageUrl(it.posterPath, "w342", { validate: true })
          || (typeof it.posterUrl === "string" && it.posterUrl.startsWith("https://") ? it.posterUrl : null);
        raw.push({
          id: iid,
          type: itType,
          name: String(it.title || it.name || ""),
          year: it.year ? String(it.year) : null,
          releaseDate: it.releaseDate || null,
          poster,
          ...(itAdult ? { adult: true } : {}),
        });
      }
      const isExtraPinned = curTmdbCol ? (x) => tmdbColByKey.get(`${x.type}:${x.id}`) === curTmdbCol : null;
      const built = this.buildCollection(
        data.name,
        type,
        imdbId,
        today,
        raw,
        this.COLLECTION_RAW_MAX_ITEMS,
        isExtraPinned,
        { requireCurrent: true },
      );
      if (!built) {
        return { collection: null, tmdbIds: new Set(), tmdbByImdb: new Map(), fromCatalog: false, complete: !catFailed };
      }
      const shownIds = new Set();
      for (const item of this.previewCollectionWindow(built)) {
        if (item.type === type) {
          const tid = tmdbByImdb.get(item.id);
          if (tid) shownIds.add(tid);
        }
      }
      return { collection: built, tmdbIds: shownIds, tmdbByImdb, fromCatalog: true, complete: true };
    },

    // TheTVDB v4 official franchise list via shared tvdb adapter (zero access to private _tvdbJwt).
    async tvdbCollection(type, imdbId, tmdbDetails, today, valid, until, opts = null) {
      const officialOnly = !!(opts && opts.officialOnly);
      const allowAdult = opts && typeof opts.includeAdult === "boolean"
        ? opts.includeAdult
        : (opts && typeof opts.allowAdult === "boolean"
          ? opts.allowAdult
          : !!(host.viewer.allowAdult && host.viewer.allowAdult()));
      if (!tvdb || !tvdb.key()) {
        return { collection: null, tmdbIds: new Set(), tmdbByImdb: new Map(), complete: true };
      }
      const left = () => Math.max(500, Math.min(this.COLLECTION_DEADLINE, until - Date.now()));
      if (!valid() || until - Date.now() < 800) return { collection: null, tmdbIds: new Set(), complete: false };
      let got;
      try {
        got = await tvdb.jwt((ms) => makeTimeoutSignal(Math.min(ms, left())));
      } catch (_) {
        return { collection: null, tmdbIds: new Set(), complete: false };
      }
      if (!valid()) return { collection: null, tmdbIds: new Set(), complete: false };
      if (got && got.refused) return { collection: null, tmdbIds: new Set(), complete: true };
      if (!got || got.rateLimited || !got.token) return { collection: null, tmdbIds: new Set(), complete: false };
      let okAll = true;
      const getJson = async (path, ms = 3000) => {
        if (!valid()) { okAll = false; return { ok: false, status: 0, data: null }; }
        const wait = Math.min(ms, left());
        const r = await tvdb.getJson(path, { token: got.token, timeoutMs: wait, signal: makeTimeoutSignal(wait) });
        if (!r.ok) { okAll = false; return { ok: false, status: r.status || 0, data: null }; }
        return { ok: true, status: r.status, data: r.data || null };
      };
      const sr = await getJson(`search/remoteid/${encodeURIComponent(imdbId)}`, 2500);
      if (!sr.ok) return { collection: null, tmdbIds: new Set(), complete: false };
      const kind = type === "series" ? "series" : "movie";
      const hit = Array.isArray(sr.data) ? sr.data.find((h) => h && h[kind] && h[kind].id) : null;
      if (!hit) return { collection: null, tmdbIds: new Set(), complete: okAll };
      const curTvdbId = Number(hit[kind].id);
      const er = await getJson(`${type === "series" ? "series" : "movies"}/${curTvdbId}/extended?short=true`, 2500);
      if (!er.ok) return { collection: null, tmdbIds: new Set(), complete: false };
      const lists = Array.isArray(er.data && er.data.lists) ? er.data.lists : [];
      const curName = (tmdbDetails && (tmdbDetails.title || tmdbDetails.name)) || (er.data && er.data.name) || "";
      const official = lists
        .filter((l) => l && l.isOfficial === true && Number(l.id) > 0 && l.name && !this.isTvdbEditorialList(l))
        .slice(0, this.TVDB_LIST_CANDIDATES_MAX);
      const fetchListGroup = async (group) => Promise.all(group.map(async (l) => {
        const lr = await getJson(`lists/${l.id}/extended`, 2500);
        if (!lr.ok || !lr.data) return null;
        const ents = (Array.isArray(lr.data.entities) ? lr.data.entities : []).filter((e) => e && (Number(e.seriesId) > 0 || Number(e.movieId) > 0));
        return {
          ...l,
          id: Number(l.id),
          isOfficial: l.isOfficial === true,
          name: String(lr.data.name || l.name || "").trim(),
          entities: ents,
          entityCount: ents.length,
        };
      }));
      let best = null;
      if (official.length) {
        const extended = await fetchListGroup(official);
        if (!valid()) return { collection: null, tmdbIds: new Set(), complete: false };
        best = this.pickTightestTvdbList(extended.filter(Boolean));
      }
      if (!best && !officialOnly) {
        const fallback = lists
          .filter((l) => l && Number(l.id) > 0 && this.isTvdbNamedFranchiseFallback(l, curName))
          .sort((a, b) => this.tvdbNamedFranchiseTier(b, curName) - this.tvdbNamedFranchiseTier(a, curName))
          .slice(0, 4);
        if (fallback.length) {
          const extended = await fetchListGroup(fallback);
          if (!valid()) return { collection: null, tmdbIds: new Set(), tmdbByImdb: new Map(), complete: false };
          best = this.pickTvdbList(extended.filter(Boolean), curName);
        }
      }
      if (!best) return { collection: null, tmdbIds: new Set(), tmdbByImdb: new Map(), complete: okAll };
      const ents = best.entities.slice().sort((a, b) => (Number(a.order) || 0) - (Number(b.order) || 0));
      const curPoster = tmdbImageUrl(tmdbDetails && tmdbDetails.poster_path, "w342", { validate: true })
        || tvdb.posterUrl(er.data && er.data.image);
      const curDate = (tmdbDetails && (tmdbDetails.release_date || tmdbDetails.first_air_date)) ||
        (er.data && (er.data.firstAired || (er.data.first_release && er.data.first_release.date) || er.data.year)) || null;
      const entries = [];
      for (let i = 0; i < ents.length; i += 8) {
        if (!valid()) { okAll = false; break; }
        const batch = ents.slice(i, i + 8);
        const res = await Promise.all(batch.map(async (ent) => {
          const isSeries = Number(ent.seriesId) > 0;
          const eid = isSeries ? Number(ent.seriesId) : Number(ent.movieId);
          const eType = isSeries ? "series" : "movie";
          if (eType === type && eid === curTvdbId) {
            return {
              id: imdbId,
              type: eType,
              name: curName,
              releaseDate: curDate,
              poster: curPoster,
              ...(isAdultMetaRow(tmdbDetails) ? { adult: true } : {}),
            };
          }
          const detail = await getJson(`${isSeries ? "series" : "movies"}/${eid}/extended?short=true`, 2500);
          if (!detail.ok || !detail.data) return null;
          const d = detail.data;
          const tt = tvdb.imdbOf(d);
          if (!tt) return null;
          const date = d.firstAired || (d.first_release && d.first_release.date) || (d.year ? String(d.year) : null);
          const dAdult = isAdultMetaRow(d);
          if (dAdult && !allowAdult) return null;
          return {
            id: tt,
            type: eType,
            name: String(d.name || ""),
            year: d.year ? String(d.year) : null,
            releaseDate: date,
            poster: tvdb.posterUrl(d.image),
            ...(dAdult ? { adult: true } : {}),
          };
        }));
        for (const item of res) if (item) entries.push(item);
      }
      const built = this.buildCollection(best.name, type, imdbId, today, entries, this.COLLECTION_RAW_MAX_ITEMS, null, { requireCurrent: true });
      if (!built) return { collection: null, tmdbIds: new Set(), tmdbByImdb: new Map(), complete: okAll };
      const tmdbIds = new Set();
      const tmdbByImdb = new Map();
      if (tmdbDetails && Number(tmdbDetails.id) > 0) tmdbByImdb.set(imdbId, Number(tmdbDetails.id));
      const enrichBudget = Math.min(this.COLLECTION_ENRICH_DEADLINE, Math.max(0, until - Date.now() - 150));
      if (valid() && enrichBudget >= 250) {
        let enrichDone = false;
        let enrichTimer;
        const curIdx = built.items.findIndex((x) => x && x.current);
        const anchorIdx = curIdx >= 0 ? curIdx : built.items.length - 1;
        const enrichQueue = built.items
          .map((item, idx) => ({ item, idx }))
          .filter(({ item }) => !(item.type === type && item.id === imdbId))
          .sort((a, b) => Math.abs(a.idx - anchorIdx) - Math.abs(b.idx - anchorIdx) || a.idx - b.idx)
          .map((e) => e.item);
        const enrichWork = (async () => {
          let cursor = 0;
          const workerCount = Math.min(8, enrichQueue.length);
          await Promise.all(Array.from({ length: workerCount }, async () => {
            while (cursor < enrichQueue.length) {
              if (!valid() || enrichDone) { okAll = false; break; }
              const item = enrichQueue[cursor++];
              let found;
              try {
                found = await veraSearch.tmdbFind(item.id);
              } catch (_) {
                okAll = false;
                continue;
              }
              if (enrichDone) return;
              if (!found || found.success === false) { okAll = false; continue; }
              const hitRes = ((item.type === "movie" ? found.movie_results : found.tv_results) || [])[0];
              if (!hitRes || !hitRes.id) continue;
              if (isAdultMetaRow(hitRes)) {
                item.adult = true;
                if (!allowAdult) continue;
              }
              if (item.type === type) {
                tmdbIds.add(hitRes.id);
                tmdbByImdb.set(item.id, hitRes.id);
              }
              const tName = String(hitRes.title || hitRes.name || "").trim();
              if (tName) item.name = tName;
              const tPoster = tmdbImageUrl(hitRes.poster_path, "w342", { validate: true });
              if (tPoster) item.poster = tPoster;
              const tDate = hitRes.release_date || hitRes.first_air_date || null;
              const bestDate = preferMorePreciseDate(tDate, item.releaseDate);
              if (bestDate !== item.releaseDate) {
                item.releaseDate = bestDate;
                item.year = (bestDate && bestDate.slice(0, 4)) || item.year;
                item.upcoming = !!(bestDate && bestDate.length === 10 && bestDate > today);
              }
            }
          }));
        })();
        await Promise.race([
          enrichWork,
          new Promise((resolve) => {
            enrichTimer = setTimeout(() => { enrichDone = true; okAll = false; resolve(); }, enrichBudget);
            if (enrichTimer && typeof enrichTimer.unref === "function") enrichTimer.unref();
          }),
        ]).finally(() => { clearTimeout(enrichTimer); enrichDone = true; });
      } else if (built.items.some((it) => !(it.type === type && it.id === imdbId))) {
        okAll = false;
      }
      if (!allowAdult) {
        built.items = built.items.filter((x) => x && !isAdultMetaRow(x));
        if (built.items.length < 2 || !built.items.some((x) => x.current)) {
          return { collection: null, tmdbIds: new Set(), tmdbByImdb: new Map(), complete: okAll };
        }
      }
      built.items.sort(chronoCompare);
      const shownIds = new Set();
      for (const item of this.previewCollectionWindow(built)) {
        if (item.type === type) {
          const tid = tmdbByImdb.get(item.id);
          if (tid) shownIds.add(tid);
        }
      }
      return { collection: built, tmdbIds: shownIds, tmdbByImdb, complete: okAll };
    },

    // AniList relations fallback for anime via shared anilist adapter (honors 429 cooldown without starving on or consuming background tagging's 20/min budget).
    async anilistCollection(type, imdbId, tmdbDetails, today, valid, until, opts = null) {
      if (!host.hasFetch()) return { collection: null, tmdbIds: new Set(), complete: true };
      if (!valid() || until - Date.now() < 1000) return { collection: null, tmdbIds: new Set(), complete: false };
      const allowAdult = opts && typeof opts.includeAdult === "boolean"
        ? opts.includeAdult
        : !!(host.viewer.allowAdult && host.viewer.allowAdult());
      const title = String((tmdbDetails && (tmdbDetails.title || tmdbDetails.name)) || "").trim();
      if (!title) return { collection: null, tmdbIds: new Set(), complete: true };
      const curYear = Number(String((tmdbDetails && (tmdbDetails.release_date || tmdbDetails.first_air_date)) || "").slice(0, 4)) || 0;
      const wait = Math.min(2800, Math.max(500, until - Date.now()));
      const query = `query($search:String){Media(search:$search,type:ANIME){id title{english romaji}startDate{year month day}format coverImage{large}relations{edges{relationType node{id title{english romaji}startDate{year month day}format coverImage{large}isAdult}}}}}`;
      const res = await anilist.query(query, { search: title }, { timeoutMs: wait, signal: makeTimeoutSignal(wait), respectBudget: false });
      if (!valid()) return { collection: null, tmdbIds: new Set(), complete: false };
      if (res.notFound) return { collection: null, tmdbIds: new Set(), complete: true };
      if (!res.ok) return { collection: null, tmdbIds: new Set(), complete: false };
      const m = res.data && res.data.Media;
      if (!m || !m.relations || !Array.isArray(m.relations.edges)) return { collection: null, tmdbIds: new Set(), complete: true };
      const mYear = Number(m.startDate && m.startDate.year) || 0;
      if (curYear && mYear && Math.abs(curYear - mYear) > 2) return { collection: null, tmdbIds: new Set(), complete: true };
      const edges = m.relations.edges.filter((e) => e && ANILIST_REL_TYPES.has(e.relationType) && e.node && (!e.node.isAdult || allowAdult) && ANILIST_FORMATS.has(e.node.format)).slice(0, 12);
      if (!edges.length) return { collection: null, tmdbIds: new Set(), complete: true };
      const fmtDate = (sd) => {
        if (!sd || !sd.year) return null;
        if (sd.month && sd.day) return `${sd.year}-${String(sd.month).padStart(2, "0")}-${String(sd.day).padStart(2, "0")}`;
        return String(sd.year);
      };
      const curPoster = tmdbImageUrl(tmdbDetails && tmdbDetails.poster_path, "w342", { validate: true })
        || (m.coverImage && m.coverImage.large) || null;
      const entries = [{
        id: imdbId,
        type,
        name: title,
        releaseDate: (tmdbDetails && (tmdbDetails.release_date || tmdbDetails.first_air_date)) || fmtDate(m.startDate),
        poster: curPoster,
      }];
      let okAll = true;
      const tmdbByKey = new Map();
      const resolved = await Promise.all(edges.map(async (edge) => {
        if (!valid()) { okAll = false; return null; }
        const n = edge.node;
        const nName = String((n.title && (n.title.english || n.title.romaji)) || "").trim();
        if (!nName) return null;
        const nType = n.format === "MOVIE" ? "movie" : "series";
        const nMedia = nType === "movie" ? "movie" : "tv";
        const nYear = Number(n.startDate && n.startDate.year) || 0;
        let sr;
        try {
          sr = await veraSearch.get(`search/${nMedia}`, { query: nName, include_adult: allowAdult });
        } catch (_) {
          okAll = false;
          return null;
        }
        if (!valid() || !sr || sr.success === false || !Array.isArray(sr.results)) {
          okAll = false;
          return null;
        }
        const wantNorm = colNormTitle(nName);
        const wantRomaji = colNormTitle(n.title && n.title.romaji);
        if (wantNorm.length < 2 && wantRomaji.length < 2) return null;
        const pick = sr.results.find((cand) => {
          if (!cand || !cand.id || (cand.adult && !allowAdult)) return false;
          const cNorm = colNormTitle(cand.title || cand.name);
          const cOrig = colNormTitle(cand.original_title || cand.original_name);
          const cYear = Number(String(cand.release_date || cand.first_air_date || "").slice(0, 4)) || 0;
          const exact = (wantNorm.length >= 2 && cNorm === wantNorm) ||
            (wantRomaji.length >= 2 && (cNorm === wantRomaji || cOrig === wantRomaji));
          if (exact) return !nYear || !cYear || Math.abs(nYear - cYear) <= 1;
          return !!(wantNorm.length >= 2 && cNorm.length >= 2 && nYear && cYear && Math.abs(nYear - cYear) <= 1 && (cNorm.includes(wantNorm) || wantNorm.includes(cNorm)));
        });
        if (!pick) return null;
        let tt;
        try {
          tt = await veraSearch.imdb(nMedia, pick.id, valid);
        } catch (_) {
          okAll = false;
          return null;
        }
        if (!/^tt\d+$/.test(tt || "")) return null;
        if (nType === type) tmdbByKey.set(`${nType}:${tt}`, pick.id);
        const poster = tmdbImageUrl(pick.poster_path, "w342", { validate: true })
          || (n.coverImage && n.coverImage.large) || null;
        const pickAdult = isAdultMetaRow(pick) || !!n.isAdult;
        if (pickAdult && !allowAdult) return null;
        return {
          id: tt,
          type: nType,
          name: String(pick.title || pick.name || nName),
          releaseDate: pick.release_date || pick.first_air_date || fmtDate(n.startDate),
          poster,
          ...(pickAdult ? { adult: true } : {}),
        };
      }));
      for (const item of resolved) if (item) entries.push(item);
      const baseTitle = String((m.title && (m.title.english || m.title.romaji)) || title).split(":")[0].trim() || title;
      const built = this.buildCollection(`${baseTitle} Collection`, type, imdbId, today, entries, this.COLLECTION_RAW_MAX_ITEMS, null, { requireCurrent: true });
      const tmdbIds = new Set();
      const tmdbByImdb = new Map();
      if (tmdbDetails && Number(tmdbDetails.id) > 0) tmdbByImdb.set(imdbId, Number(tmdbDetails.id));
      if (built) {
        for (const item of this.previewCollectionWindow(built)) {
          const tid = tmdbByKey.get(`${item.type}:${item.id}`);
          if (tid) {
            tmdbIds.add(tid);
            if (item.type === type) tmdbByImdb.set(item.id, tid);
          }
        }
      }
      return { collection: built, tmdbIds, tmdbByImdb, complete: okAll };
    },
  };
}
