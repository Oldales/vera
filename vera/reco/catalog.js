// Vera: pre-pooled multi-DB catalog client (`vera-catalog` Cloudflare Worker over D1 + R2).
// Powers calibrated multi-DB Highest Rated Browse, cross-DB subgenre & Hidden Gem Mood retrieval,
// and 1-request batch tag/IMDb enrichment — failing open seamlessly to live TMDB/AniList when
// offline, disabled, or running inside sliced VM unit tests without CATALOG_ENDPOINT.
// Also asks the Worker which titles fit a Mood's own description (fetchMoodSearch) and reads the semantic neighbours
// it keeps next to Layer 2's (fetchNeighborLists).
// Seams: search (seedImdb), genres (TMDB_GENRE_NAMES), vectors (vera/reco/vector-search.js), fetch (injectable), endpoint (injectable;
// defaults to global CATALOG_ENDPOINT when defined).

import { resolveHost } from "./host.js";

export function createCatalog(deps = {}) {
  const host = resolveHost(deps.host);
  const veraSearch = deps.search;
  const veraVectors = deps.vectors;
  const getFetch = () => (typeof deps.fetch === "function" ? deps.fetch : (host.hasFetch() ? (u, i) => host.fetch(u, i) : null));
  const getEndpoint = () => {
    if (typeof deps.endpoint === "function") return String(deps.endpoint() || "").replace(/\/+$/, "");
    if (typeof deps.endpoint === "string") return deps.endpoint.replace(/\/+$/, "");
    return String(host.catalogEndpoint() || "").replace(/\/+$/, "");
  };
  // Static edge assets (`vera-catalog-static`). Hermetic unit tests that inject a custom `deps.endpoint`
  // without `deps.staticEndpoint` stay off the live static host.
  const getStaticEndpoint = () => {
    if (typeof deps.staticEndpoint === "function") return String(deps.staticEndpoint() || "").replace(/\/+$/, "");
    if (typeof deps.staticEndpoint === "string") return deps.staticEndpoint.replace(/\/+$/, "");
    if (deps.endpoint !== undefined) return "";
    return host && typeof host.catalogStaticEndpoint === "function"
      ? String(host.catalogStaticEndpoint() || "").replace(/\/+$/, "")
      : "";
  };

  const COOLDOWN_MS = 60 * 1000;
  const QUERY_TIMEOUT_MS = 4500;
  const BATCH_TIMEOUT_MS = 3500;
  const MAX_CATALOG_PAGE = 50;
  const STATIC_SHARD_TTL_MS = 6 * 3600 * 1000;
  const STATIC_SHARD_KEEP = 64;
  const STATIC_ID_MAP_TTL_MS = 24 * 3600 * 1000;
  const STATIC_ID_MAP_BACKOFF_MS = 10 * 60 * 1000;
  const STATIC_ID_MAP_TIMEOUT_BACKOFF_MS = 60 * 1000;
  const STATIC_TV_NOISE = "10767,10763,10766";
  const STATIC_BROWSE_SORTS = new Set(["score", "popular", "newest", "gem"]);
  const STATIC_BROWSE_BASE_KEYS = new Set(["media", "sort", "dir", "page", "limit", "hasImdb", "releasedBefore", "isAnime", "excludeTvGenres"]);

  let cooldownUntil = 0;
  // Independent cooldown for static asset host (`CatalogStaticSpec.lean` static_cooldown_preserves_worker).
  let staticCooldownUntil = 0;
  // Isolated backoff for optional `/s/v1/ids.json` so a 404 before deploy NEVER trips `staticCooldownUntil`.
  let idMapBackoffUntil = 0;
  // The same for the billboard's recent lists (`CatalogStaticSpec.recent_failure_preserves_main_static_cooldown`).
  let recentBackoffUntil = 0;
  let idMapSnap = null;
  let idMapInFlight = null;
  let idMapGen = 0;
  const staticShardCache = new Map();
  const staticShardInFlight = new Map();
  let staticShardGen = 0;
  // Title id -> what its last default-audience franchise answer rested on (see `franchiseEvidence`).
  const franchiseEvidenceById = new Map();

  const MAX_INT32 = 0x7fffffff;

  const bsearchInt32 = (keys, vals, target) => {
    let lo = 0;
    let hi = keys.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      const k = keys[mid];
      if (k === target) return vals[mid];
      if (k < target) lo = mid + 1; else hi = mid - 1;
    }
    return 0;
  };

  // Compact sorted Int32Array bidirectional table (~864 KB for 54k titles vs ~7 MB of Maps).
  const buildIdTable = (arr) => {
    const cap = arr.length >>> 1;
    const rawT = new Int32Array(cap);
    const rawI = new Int32Array(cap);
    let n = 0;
    let sortedByT = true;
    let prevT = 0;
    for (let i = 0; i + 1 < arr.length; i += 2) {
      const tid = Number(arr[i]);
      const inum = Number(arr[i + 1]);
      if (Number.isInteger(tid) && tid > 0 && tid <= MAX_INT32
        && Number.isInteger(inum) && inum > 0 && inum <= MAX_INT32) {
        if (tid < prevT) sortedByT = false;
        prevT = tid;
        rawT[n] = tid;
        rawI[n] = inum;
        n++;
      }
    }
    let t2iKeys, t2iVals;
    if (sortedByT) {
      t2iKeys = n === cap ? rawT : rawT.subarray(0, n);
      t2iVals = n === cap ? rawI : rawI.subarray(0, n);
    } else {
      const ord = new Int32Array(n);
      for (let i = 0; i < n; i++) ord[i] = i;
      ord.sort((a, b) => rawT[a] - rawT[b]);
      t2iKeys = new Int32Array(n);
      t2iVals = new Int32Array(n);
      for (let i = 0; i < n; i++) {
        t2iKeys[i] = rawT[ord[i]];
        t2iVals[i] = rawI[ord[i]];
      }
    }
    const ordI = new Int32Array(n);
    for (let i = 0; i < n; i++) ordI[i] = i;
    ordI.sort((a, b) => (rawI[a] - rawI[b]) || (a - b));
    const i2tKeys = new Int32Array(n);
    const i2tVals = new Int32Array(n);
    let m = 0;
    let prevI = -1;
    for (let i = 0; i < n; i++) {
      const idx = ordI[i];
      const inum = rawI[idx];
      if (inum === prevI) continue;
      prevI = inum;
      i2tKeys[m] = inum;
      i2tVals[m] = rawT[idx];
      m++;
    }
    return {
      t2iKeys,
      t2iVals,
      i2tKeys: m === n ? i2tKeys : i2tKeys.subarray(0, m),
      i2tVals: m === n ? i2tVals : i2tVals.subarray(0, m),
    };
  };

  const parseStaticIdMap = (raw) => {
    if (!raw || typeof raw !== "object") return null;
    const mArr = Array.isArray(raw.m) ? raw.m : null;
    const tArr = Array.isArray(raw.t) ? raw.t : null;
    if (!mArr || !tArr) return null;
    return { at: Date.now(), m: buildIdTable(mArr), t: buildIdTable(tArr) };
  };

  const formatImdbNum = (n) => (n > 0 ? `tt${String(n).padStart(7, "0")}` : null);
  const parseImdbNum = (imdbId) => {
    const s = String(imdbId || "").trim();
    if (!/^tt\d{7,10}$/.test(s)) return 0;
    const n = Number(s.slice(2));
    return Number.isInteger(n) && n > 0 && n <= MAX_INT32 && String(n).padStart(7, "0") === s.slice(2) ? n : 0;
  };

  // Deterministic 3-hex-char shard hash (FNV-1a + Murmur3 finalizer), 1:1 with `tools/catalog-shared/taxonomy.mjs`.
  const shardOf = (key, bits = 10) => {
    const s = String(key || "");
    let h = 0x811c9dc5;
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    h ^= h >>> 16;
    h = Math.imul(h, 0x85ebca6b);
    h ^= h >>> 13;
    h = Math.imul(h, 0xc2b2ae35);
    h ^= h >>> 16;
    const b = bits === 12 ? 12 : 10;
    return ((h >>> 0) & ((1 << b) - 1)).toString(16).padStart(3, "0");
  };

  const isDefaultAudience = ({ kidsAge = 0, isKids = false, includeAdult = false } = {}) =>
    !(Number(kidsAge) > 0) && !isKids && includeAdult !== true;

  // Matches `CatalogStaticSpec.browseStaticEligible` and `static-assets.mjs` presets.
  const browseStaticPreset = (params, nowMs = Date.now()) => {
    if (!params || typeof params !== "object") return null;
    if (params.kidsSafe || params.maxAge || params.includeAdult) return null;
    for (const k of Object.keys(params)) {
      if (!STATIC_BROWSE_BASE_KEYS.has(k)) return null;
    }
    if (params.dir !== "desc" || params.hasImdb !== "1") return null;
    if (Number(params.limit) !== 24) return null;
    const pg = Number(params.page);
    if (pg !== 1 && pg !== 2 && pg !== 3) return null;
    if (!STATIC_BROWSE_SORTS.has(params.sort)) return null;
    if (params.releasedBefore !== isoDaysOffset(0, nowMs)) return null;
    let mediaKey = null;
    if (params.isAnime === "1") {
      if (params.media !== "tv" || params.excludeTvGenres !== STATIC_TV_NOISE) return null;
      mediaKey = "anime";
    } else if (params.media === "movie") {
      if (params.excludeTvGenres) return null;
      mediaKey = "movie";
    } else if (params.media === "tv" || params.media === "all") {
      if (params.excludeTvGenres !== STATIC_TV_NOISE) return null;
      mediaKey = params.media;
    } else {
      return null;
    }
    return `/s/v1/browse/${mediaKey}-${params.sort}-p${pg}.json`;
  };

  // (`onFail`: a file that may not be there yet keeps a backoff of its own instead of stopping the other static files)
  const fetchStaticJson = async (path, { timeoutMs = QUERY_TIMEOUT_MS, force = false, onFail = null } = {}) => {
    const coolDown = () => {
      if (typeof onFail === "function") onFail();
      else staticCooldownUntil = Date.now() + COOLDOWN_MS;
    };
    const base = getStaticEndpoint();
    const fn = getFetch();
    if (!base || !fn || (!force && Date.now() < staticCooldownUntil)) return { ok: false, data: null };
    const hit = staticShardCache.get(path);
    if (hit && Date.now() - hit.at < STATIC_SHARD_TTL_MS) {
      staticShardCache.delete(path);
      staticShardCache.set(path, hit);
      return { ok: true, data: hit.data };
    }
    if (hit) staticShardCache.delete(path);
    if (staticShardInFlight.has(path)) return staticShardInFlight.get(path);
    const gen = staticShardGen;
    const p = (async () => {
      try {
        const res = await fn(`${base}${path}`, {
          method: "GET",
          headers: { Accept: "application/json" },
          signal: makeSignal(timeoutMs),
        });
        if (!res || res.status !== 200) {
          coolDown();
          return { ok: false, data: null };
        }
        const data = await res.json();
        if (!data || typeof data !== "object" || Array.isArray(data)) {
          coolDown();
          return { ok: false, data: null };
        }
        if (staticShardGen === gen) {
          staticShardCache.set(path, { at: Date.now(), data });
          while (staticShardCache.size > STATIC_SHARD_KEEP) staticShardCache.delete(staticShardCache.keys().next().value);
        }
        return { ok: true, data };
      } catch (err) {
        if (!isAbortOrTimeout(err)) coolDown();
        return { ok: false, data: null };
      }
    })().finally(() => { if (staticShardInFlight.get(path) === p) staticShardInFlight.delete(path); });
    staticShardInFlight.set(path, p);
    return p;
  };

  // Home's billboard: recent titles many people know, best known first. The daily build makes the same three answers
  // (`RECENT_LISTS` in tools/catalog-builder/static-assets.mjs). Anime is a list of its own: AniList's popularity puts it
  // above nearly every other series.
  const RECENT_DAYS = 180;
  const RECENT_LIMIT = 60;
  const RECENT_LISTS = {
    films: { media: "movie", minScore: "620" },
    series: { media: "tv", isAnime: "0", excludeTvGenres: STATIC_TV_NOISE, minScore: "640" },
    anime: { media: "tv", isAnime: "1", excludeTvGenres: STATIC_TV_NOISE, minScore: "700" },
  };
  const RECENT_BACKOFF_MS = 10 * 60 * 1000;

  // Description search keeps its own quiet time: when it's down, the rest of the catalog goes on as before.
  // "disabled" and an older Worker can last for days, the day's budget until midnight, the rest a minute.
  const MOOD_SEARCH_PATH = "/v1/moods/search";
  const FORYOU_SEARCH_PATH = "/v1/for-you/search";
  const MOOD_SEARCH_TTL = 30 * 60 * 1000;
  const MOOD_SEARCH_KEEP = 20;
  const MOOD_QUIET = { disabled: 30 * 60 * 1000, missing: 30 * 60 * 1000, budget: 10 * 60 * 1000 };
  let moodQuietUntil = 0;
  let forYouQuietUntil = 0;
  let forYouDisabledUntil = 0;
  let moodSearchEpoch = 0;
  // request body -> { at, items }; in memory only, and gone on an account switch (forgetMoodSearches)
  const moodAnswers = new Map();
  const moodInFlight = new Map();
  // Title intelligence RAM cache (`pathId[:ep]` -> { at, title }) + in-flight coalescing
  const TITLE_INTEL_TTL = 30 * 60 * 1000;
  const TITLE_INTEL_KEEP = 128;
  const titleIntelCache = new Map();
  const titleIntelInFlight = new Map();
  let titleIntelGen = 0;
  // What happened to the last searches, without the description or anything about the viewer.
  const moodSearches = [];

  const isoDaysOffset = (daysOffset = 0, nowMs = Date.now()) => {
    const dt = new Date(nowMs + daysOffset * 86400000);
    const y = dt.getUTCFullYear();
    const m = String(dt.getUTCMonth() + 1).padStart(2, "0");
    const d = String(dt.getUTCDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
  };

  const makeSignal = (ms) => (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function"
    ? AbortSignal.timeout(ms) : undefined);

  // Audience filters for every catalog read. Kids and age caps win and never carry includeAdult.
  const audienceParams = ({ kidsAge = 0, isKids = false, includeAdult = false } = {}) => {
    const age = Number(kidsAge) || 0;
    if (age > 0) return { maxAge: String(Math.min(21, Math.floor(age))) };
    if (isKids) return { kidsSafe: "1" };
    if (includeAdult === true) return { includeAdult: "1" };
    return {};
  };
  // The viewer's 18+ opt-in (fail-closed when the host has no such port).
  const viewerAllowsAdult = () => !!(host && host.viewer && typeof host.viewer.allowAdult === "function"
    && host.viewer.allowAdult() === true);
  // A Mood's effective opt-in: the gate rules decide when they say so, else the viewer's setting.
  const moodAllowsAdult = (rules, kids, kidsAge) => !kids && !(Number(kidsAge) > 0)
    && (rules && rules.includeAdult !== undefined ? rules.includeAdult === true : viewerAllowsAdult());

  const isAbortOrTimeout = (err) => {
    const name = String((err && err.name) || "");
    return name === "AbortError" || name === "TimeoutError";
  };

  /** Film genre numbers as the asked media numbers them; with both media, only those both number alike. */
  const genresForMedia = (ids, media, sources) => {
    const toTv = (g) => (sources && typeof sources.mapGenreToTv === "function" ? sources.mapGenreToTv(g) : null);
    const all = [...new Set(ids)];
    if (media === "movie") return all;
    return media === "tv" ? [...new Set(all.map(toTv).filter(Boolean))] : all.filter((g) => toTv(g) === g);
  };
  const extractGenreMap = (g) => {
    if (Array.isArray(g)) {
      return { req: g.map(Number).filter((n) => n > 0), neg: [] };
    }
    if (!g || typeof g !== "object") return { req: [], neg: [] };
    const req = [], neg = [];
    for (const [k, v] of Object.entries(g)) {
      const id = Number(k);
      if (!(id > 0)) continue;
      if (v === 1) req.push(id);
      else if (v === -1) neg.push(id);
    }
    return { req, neg };
  };

  const noteMoodSearch = (entry) => {
    moodSearches.push({ at: Date.now(), ...entry });
    if (moodSearches.length > MOOD_SEARCH_KEEP) moodSearches.shift();
  };

  // One neighbour the Worker sent, as the TMDB-like row More Like This and For You read.
  const neighborRow = (n) => {
    if (!n || !Number.isInteger(Number(n.tmdbId)) || Number(n.tmdbId) <= 0) return null;
    const media = n.media === "tv" ? "tv" : "movie";
    const dateStr = typeof n.releaseDate === "string" && n.releaseDate ? n.releaseDate : "";
    const imdbV = Number(n.scores && n.scores.imdb && n.scores.imdb.v) || 0;
    const tmdbV = Number(n.scores && n.scores.tmdb && n.scores.tmdb.v) || 0;
    const alV = Number(n.scores && n.scores.al && n.scores.al.v) || 0;
    const rawPop = Number(n.pop) || 0;
    const tmdbLikePop = rawPop > 0 ? Math.round((rawPop / 1000) * 120 * 10) / 10 : 0;
    const score10 = Number(n.score) > 0 ? Math.round(Number(n.score)) / 100 : 0;
    return {
      id: Number(n.tmdbId),
      title: media === "movie" ? n.title : undefined,
      name: media === "tv" ? n.title : undefined,
      release_date: media === "movie" ? dateStr : undefined,
      first_air_date: media === "tv" ? dateStr : undefined,
      poster_path: n.posterPath || null,
      genre_ids: Array.isArray(n.genreIds) ? n.genreIds.map(Number).filter((g) => g > 0) : [],
      vote_average: score10 || Number(n.scores && n.scores.tmdb && n.scores.tmdb.r) || 0,
      vote_count: tmdbV > 0 ? tmdbV : (imdbV > 0 ? Math.round(imdbV / 10) : alV),
      popularity: tmdbLikePop,
      original_language: n.lang || "",
      adult: !!n.isAdult,
      _digitalDate: typeof n.digitalDate === "string" ? n.digitalDate : "",
      _media: media,
      _imdbId: typeof n.imdbId === "string" && /^tt\d+$/.test(n.imdbId) ? n.imdbId : null,
    };
  };

  return {
    enabled(now = Date.now()) {
      return !!getEndpoint() && !!getFetch() && now >= cooldownUntil;
    },

    staticEnabled(now = Date.now()) {
      return !!getStaticEndpoint() && !!getFetch() && now >= staticCooldownUntil;
    },

    /** There is a catalog to ask, also while it rests after an error. */
    reachable() {
      return !!getFetch() && (!!getEndpoint() || !!getStaticEndpoint());
    },

    resetCooldown() {
      cooldownUntil = 0;
      staticCooldownUntil = 0;
      idMapBackoffUntil = 0;
      recentBackoffUntil = 0;
      forYouQuietUntil = 0;
      forYouDisabledUntil = 0;
      titleIntelGen += 1;
      titleIntelCache.clear();
      titleIntelInFlight.clear();
      staticShardGen += 1;
      staticShardCache.clear();
      staticShardInFlight.clear();
      franchiseEvidenceById.clear();
      idMapGen += 1;
      idMapSnap = null;
      idMapInFlight = null;
    },

    /**
     * Loads and caches the compact non-adult static TMDB<->IMDb ID map (`/s/v1/ids.json`, 24h TTL).
     * Uses an isolated backoff on 404/error so a missing file before deploy never trips `staticCooldownUntil`
     * or hits the dynamic Worker (`CatalogStaticSpec.staticIdMapIncludes`).
     */
    async ensureStaticIdMap({ timeoutMs = 2500 } = {}) {
      if (idMapSnap && Date.now() - idMapSnap.at < STATIC_ID_MAP_TTL_MS) return idMapSnap;
      const base = getStaticEndpoint();
      const fn = getFetch();
      if (!base || !fn || !this.staticEnabled() || Date.now() < idMapBackoffUntil) return null;
      if (idMapInFlight) return idMapInFlight;
      const gen = idMapGen;
      const p = (async () => {
        try {
          const safeTimeout = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : 2500;
          const res = await fn(`${base}/s/v1/ids.json`, {
            method: "GET",
            headers: { Accept: "application/json" },
            signal: makeSignal(safeTimeout),
          });
          if (!res || res.status !== 200) {
            idMapBackoffUntil = Date.now() + STATIC_ID_MAP_BACKOFF_MS;
            return null;
          }
          const parsed = parseStaticIdMap(await res.json());
          if (!parsed) {
            idMapBackoffUntil = Date.now() + STATIC_ID_MAP_BACKOFF_MS;
            return null;
          }
          if (idMapGen === gen) idMapSnap = parsed;
          return parsed;
        } catch (err) {
          idMapBackoffUntil = Date.now() + (isAbortOrTimeout(err) ? STATIC_ID_MAP_TIMEOUT_BACKOFF_MS : STATIC_ID_MAP_BACKOFF_MS);
          return null;
        }
      })();
      idMapInFlight = p;
      p.finally(() => { if (idMapInFlight === p) idMapInFlight = null; });
      return p;
    },

    lookupStaticImdbId(media, tmdbId) {
      const snap = idMapSnap;
      if (!snap || Date.now() - snap.at >= STATIC_ID_MAP_TTL_MS) return null;
      const tid = Number(tmdbId);
      if (!Number.isInteger(tid) || tid <= 0 || tid > MAX_INT32) return null;
      const tbl = (media === "tv" || media === "series") ? snap.t : snap.m;
      return formatImdbNum(bsearchInt32(tbl.t2iKeys, tbl.t2iVals, tid));
    },

    lookupStaticTmdbId(media, imdbId) {
      const snap = idMapSnap;
      if (!snap || Date.now() - snap.at >= STATIC_ID_MAP_TTL_MS) return 0;
      const inum = parseImdbNum(imdbId);
      if (!inum) return 0;
      const tbl = (media === "tv" || media === "series") ? snap.t : snap.m;
      return bsearchInt32(tbl.i2tKeys, tbl.i2tVals, inum);
    },

    async resolveStaticImdbId(media, tmdbId, opts = {}) {
      const hit = this.lookupStaticImdbId(media, tmdbId);
      if (hit) return hit;
      const snap = await this.ensureStaticIdMap(opts);
      if (!snap) return null;
      return this.lookupStaticImdbId(media, tmdbId);
    },

    async resolveStaticTmdbId(media, imdbId, opts = {}) {
      const hit = this.lookupStaticTmdbId(media, imdbId);
      if (hit > 0) return hit;
      const snap = await this.ensureStaticIdMap(opts);
      if (!snap) return 0;
      return this.lookupStaticTmdbId(media, imdbId);
    },

    async getJsonStatus(path, params = {}, { timeoutMs = QUERY_TIMEOUT_MS, force = false } = {}) {
      const base = getEndpoint();
      const fn = getFetch();
      // (`force`: a request the viewer asked for themselves, such as Retry, goes out even during the cooldown)
      if (!base || !fn || (!force && Date.now() < cooldownUntil)) return { ok: false, status: 0, data: null, failed: !!base && !!fn };
      const u = new URL(`${base}${path}`);
      for (const [k, v] of Object.entries(params || {})) {
        if (v === undefined || v === null || v === "") continue;
        u.searchParams.set(k, String(v));
      }
      try {
        const res = await fn(u.toString(), {
          method: "GET",
          headers: { Accept: "application/json" },
          signal: makeSignal(timeoutMs),
        });
        if (!res) return { ok: false, status: 0, data: null, failed: true };
        if (res.status >= 500 || res.status === 429) {
          cooldownUntil = Date.now() + COOLDOWN_MS;
          return { ok: false, status: res.status, data: null, failed: true };
        }
        if (res.status === 404) return { ok: false, status: 404, data: null, failed: false };
        if (!res.ok) return { ok: false, status: res.status, data: null, failed: true };
        return { ok: true, status: res.status, data: await res.json(), failed: false };
      } catch (err) {
        // Client-side deadline aborts (e.g. tight Home mood budget) must NOT trip the global cooldown
        if (!isAbortOrTimeout(err)) cooldownUntil = Date.now() + COOLDOWN_MS;
        return { ok: false, status: 0, data: null, failed: true };
      }
    },

    async getJson(path, params = {}, opts = {}) {
      const r = await this.getJsonStatus(path, params, opts);
      return r.ok ? r.data : null;
    },

    /**
     * Converts a `vera-catalog` item into a TMDB-compatible row consumed by Browse, Moods,
     * `candidateEligible`, `rankMoodDeterministic`, and `resolveRows`.
     * Keeps `vote_count` on TMDB's native scale (falling back to IMDb only when TMDB count is 0)
     * so TMDB-calibrated gates like Hidden Gems `maxVotes` never falsely reject catalog rows.
     */
    toTmdbRow(item, { lensId = "catalog", requiredAnyGenres = null } = {}) {
      if (!item || !Number.isInteger(Number(item.tmdbId)) || Number(item.tmdbId) <= 0) return null;
      const media = item.media === "tv" ? "tv" : "movie";
      const tmdbId = Number(item.tmdbId);
      const imdbV = Number(item.scores && item.scores.imdb && item.scores.imdb.v) || 0;
      const tmdbV = Number(item.scores && item.scores.tmdb && item.scores.tmdb.v) || 0;
      const alV = Number(item.scores && item.scores.al && item.scores.al.v) || 0;
      const scoreVal = Number(item.score) > 0 ? Math.round(Number(item.score)) / 100 : 0;
      // Scale catalog pop (0..1000) into TMDB-like popularity range (~1..150) so it never dominates TMDB rows
      const rawPop = Number(item.pop) || 0;
      const tmdbLikePop = rawPop > 0 ? Math.round((rawPop / 1000) * 120 * 10) / 10 : 0;
      const t = {
        id: tmdbId,
        title: media === "movie" ? item.title : undefined,
        name: media === "tv" ? item.title : undefined,
        original_title: media === "movie" ? (item.origTitle || item.title) : undefined,
        original_name: media === "tv" ? (item.origTitle || item.title) : undefined,
        original_language: item.lang || "",
        release_date: media === "movie" ? (item.releaseDate || "") : undefined,
        first_air_date: media === "tv" ? (item.releaseDate || "") : undefined,
        poster_path: item.posterPath || null,
        backdrop_path: item.backdropPath || null,
        overview: typeof item.overview === "string" ? item.overview : "",
        genre_ids: Array.isArray(item.genreIds) ? item.genreIds.map(Number).filter((n) => n > 0) : [],
        vote_average: scoreVal || Number(item.scores && item.scores.tmdb && item.scores.tmdb.r) || 0,
        vote_count: tmdbV > 0 ? tmdbV : (imdbV > 0 ? Math.round(imdbV / 10) : alV),
        popularity: tmdbLikePop,
        adult: !!item.isAdult,
        _imdbId: typeof item.imdbId === "string" && /^tt\d+$/.test(item.imdbId) ? item.imdbId : null,
        _catalogScore: Number(item.score) || 0,
        _catalogGemScore: Number(item.gemScore) || 0,
        _catalogVoteCount: Math.max(imdbV, tmdbV, alV),
        _catalogScores: item.scores || null,
        _kwIds: Array.isArray(item.kwIds) ? item.kwIds : [],
        _subgenres: Array.isArray(item.subgenres) ? item.subgenres : [],
        _tags: Array.isArray(item.tags) ? item.tags : [],
        _net: item.net || "",
        _netId: Number(item.netId) || 0,
        _runtime: Number(item.runtime) || 0,
      };
      return {
        key: `${media}:${tmdbId}`,
        media,
        t,
        lensId,
        source: "catalog",
        ...(Array.isArray(requiredAnyGenres) && requiredAnyGenres.length ? { requiredAnyGenres } : {}),
      };
    },

    /**
     * Pre-seeds IMDb IDs via `veraSearch.seedImdb` (preserving disk cache load — never bypassing it).
     * Intentionally does NOT flood `vera.forYouTags` (900-entry cap) on Browse scrolling so
     * viewer library tags are never evicted; only explicit `enrichBatch` populates `vera.forYouTags`.
     */
    seedImdbIds(items) {
      if (!Array.isArray(items) || !items.length || !veraSearch) return;
      const movieYears = [];
      for (const item of items) {
        if (!item || !Number(item.tmdbId)) continue;
        if (typeof item.imdbId !== "string" || !/^tt\d+$/.test(item.imdbId)) continue;
        const media = item.media === "tv" ? "tv" : "movie";
        const tmdbId = Number(item.tmdbId);
        if (typeof veraSearch.seedImdb === "function") {
          veraSearch.seedImdb(media, tmdbId, item.imdbId);
        } else if (veraSearch.imdbMem && typeof veraSearch.imdbMem === "object") {
          veraSearch.imdbMem[`${media}:${tmdbId}`] = item.imdbId;
        }
        if (media === "movie" && (item.releaseDate || item.year)) {
          movieYears.push([item.imdbId, item.releaseDate || item.year]);
        }
      }
      if (movieYears.length) {
        if (typeof veraSearch.rememberFilmYears === "function") veraSearch.rememberFilmYears(movieYears);
        else if (typeof veraSearch.rememberFilmYear === "function") {
          for (const [id, y] of movieYears) veraSearch.rememberFilmYear(id, y);
        }
      }
    },

    /**
     * Translates a Vera Search/Browse filter object `f` into `/v1/query` params.
     * Preserves user sort choice (never overrides `newest` etc. with `gem`) and matches
     * Vera's Anime tab (`media=tv&isAnime=1`).
     */
    browseQueryParams(f, page = 1, { kidsAge = 0, isKids = false, includeAdult = viewerAllowsAdult(), limit = 24, nowMs = Date.now() } = {}) {
      if (!f || f.catalog || f.person) return null;
      const pg = Math.floor(Number(page) || 1);
      if (pg < 1 || pg > MAX_CATALOG_PAGE) return null;
      const media = f.type === "movie" ? "movie"
        : (f.type === "series" || f.type === "tv" || f.type === "anime") ? "tv"
        : "all";
      const inc = Object.keys(f.genres || {}).filter((k) => f.genres[k] === 1);
      const exc = [
        ...Object.keys(f.genres || {}).filter((k) => f.genres[k] === -1),
        ...(Array.isArray(f.excludeGenres) ? f.excludeGenres.map(String) : []),
      ];
      // (series: the same Talk/News/Soap default as TMDB browsing, REV 174; a series-only filter, so All keeps its films)
      const tvNoise = media !== "movie" && veraSearch && typeof veraSearch.tvNoiseHidden === "function" ? veraSearch.tvNoiseHidden(f) : [];
      // (Most watched, REV 175: the catalog's popularity is mostly lifetime vote volume)
      const sortMap = { rated: "score", popular: "popular", votes: "popular", newest: "newest", az: "az", gem: "gem", ep_avg: "ep_avg", ep_consistency: "ep_consistency" };
      // Hidden gems (REV 174): the gem set under any sort; "popular" (the preset's default) ranks by gem score.
      const gems = !!f.gems;
      const sort = gems && (!f.sort || f.sort === "popular") ? "gem" : (sortMap[f.sort] || "score");
      const ascDefault = sort === "az";
      const dir = f.reverse ? (ascDefault ? "desc" : "asc") : (ascDefault ? "asc" : "desc");

      const p = {
        media,
        sort,
        dir,
        page: pg,
        limit: Math.max(1, Math.min(60, Math.floor(Number(limit) || 24))),
        hasImdb: "1",
        ...audienceParams({ kidsAge, isKids, includeAdult: includeAdult === true }),
      };

      if (gems && sort !== "gem") p.gems = "1";
      if (f.type === "anime") p.isAnime = "1";
      if (inc.length) p.genres = [...new Set(inc)].join(",");
      else if (Array.isArray(f.anyGenres) && f.anyGenres.length) p.anyGenres = [...new Set(f.anyGenres)].join(",");
      if (exc.length) p.excludeGenres = [...new Set(exc)].join(",");
      if (tvNoise.length) p.excludeTvGenres = [...new Set(tvNoise)].join(",");
      // (Hidden gems keep their age floor even with Include unreleased on)
      if (Number(f.minAgeDays) > 0 && (!f.unreleased || gems)) p.releasedBefore = isoDaysOffset(-Number(f.minAgeDays), nowMs);
      else if (!f.unreleased) p.releasedBefore = isoDaysOffset(0, nowMs);
      if (Number(f.recentDays) > 0) p.releasedAfter = isoDaysOffset(-Number(f.recentDays), nowMs);
      if (Array.isArray(f.decades) && f.decades.length) p.decades = f.decades.join(",");
      if (Array.isArray(f.languages) && f.languages.length) p.languages = f.languages.join(",");
      if (Number(f.rating) > 0) p.minScore = String(Math.min(950, Math.round(Number(f.rating) * 100)));
      if (media === "movie" && f.length && f.length !== "any") {
        if (f.length === "short") p.runtimeMax = "89";
        else if (f.length === "medium") { p.runtimeMin = "90"; p.runtimeMax = "150"; }
        else if (f.length === "long") p.runtimeMin = "151";
      } else if (media === "tv" && f.length === "short") {
        p.runtimeMax = "35";
      }
      if (Array.isArray(f.keywords) && f.keywords.length) p.keywords = f.keywords.slice(0, 10).join(",");
      if (Array.isArray(f.excludeKeywords) && f.excludeKeywords.length) p.excludeKeywords = f.excludeKeywords.slice(0, 10).join(",");
      if (Number(f.company) > 0) p.company = String(Number(f.company));
      if (Number(f.network) > 0) p.network = String(Number(f.network));
      if (Array.isArray(f.awards) && f.awards.length) p.awards = f.awards.slice(0, 8).join(",");
      if (Array.isArray(f.sourceMaterial) && f.sourceMaterial.length) p.sourceMaterial = f.sourceMaterial.slice(0, 6).join(",");
      else if (typeof f.sourceMaterial === "string" && f.sourceMaterial.trim()) p.sourceMaterial = f.sourceMaterial.trim();
      return p;
    },

    async browsePage(f, page = 1, { kidsAge = 0, isKids = false, includeAdult = viewerAllowsAdult(), limit = 24, check = () => {}, force = false } = {}) {
      // (`force` skips only the cooldown: an endpoint and fetch are still needed)
      const now = Date.now();
      const canWorker = this.enabled(force ? Infinity : now);
      const canStatic = this.staticEnabled(force ? Infinity : now);
      if (!canWorker && !canStatic) return null;
      const pg = Math.floor(Number(page) || 1);
      if (pg > MAX_CATALOG_PAGE) {
        return { rows: [], more: false, total: null, fromCatalog: true };
      }
      const params = this.browseQueryParams(f, pg, { kidsAge, isKids, includeAdult, limit, nowMs: now });
      if (!params) return null;
      let data = null;
      const presetPath = canStatic ? browseStaticPreset(params, now) : null;
      if (presetPath) {
        const st = await fetchStaticJson(presetPath, { timeoutMs: QUERY_TIMEOUT_MS, force });
        if (st.ok) data = st.data;
      }
      if (!data) {
        if (!canWorker) return null;
        data = await this.getJson("/v1/query", params, { force });
      }
      check();
      if (!data || !Array.isArray(data.items)) return null;
      // (an older Worker ignores gems=1 and answers the plain sort: not the gem set, so not an answer)
      if (params.gems === "1" && data.gems !== true) return null;
      // (Hidden gems are the catalog's set alone: an empty answer is no gems, never TMDB's discover)
      const empty = () => (pg > 1 || (f && f.gems) ? { rows: [], more: false, total: pg > 1 ? null : 0, fromCatalog: true } : null);
      if (!data.items.length) return empty();
      const rows = data.items.map((item) => this.toTmdbRow(item)).filter(Boolean);
      // (rows without a TMDB id can't be shown; the schema forbids them, so a page of only those is a fault, not
      // the end of the list: page 1 falls back, a later page shows Retry)
      if (!rows.length) return data.more ? null : empty();
      return {
        rows,
        more: !!data.more && pg < MAX_CATALOG_PAGE,
        total: null,
        fromCatalog: true,
      };
    },

    /** `/v1/query` params of one recent list (`films`, `series` or `anime`), before the viewer's audience. */
    recentParams(list, nowMs = Date.now()) {
      const own = Object.prototype.hasOwnProperty.call(RECENT_LISTS, list) ? RECENT_LISTS[list] : null;
      return own && {
        ...own,
        sort: "popular",
        dir: "desc",
        page: "1",
        limit: String(RECENT_LIMIT),
        hasImdb: "1",
        releasedAfter: isoDaysOffset(-RECENT_DAYS, nowMs),
        releasedBefore: isoDaysOffset(0, nowMs),
        include: "overview",
      };
    },

    /**
     * One recent list for Home's billboard: the daily file for the default audience, else the Worker. Rows are
     * `toTmdbRow`'s with `_digitalDate`. Empty when neither answers (the billboard then asks TMDB, with a key).
     */
    async fetchRecent(list, { kidsAge = 0, isKids = false, includeAdult = viewerAllowsAdult(), timeoutMs = 1800 } = {}) {
      const params = this.recentParams(list);
      if (!params) return [];
      let data = null;
      if (isDefaultAudience({ kidsAge, isKids, includeAdult }) && this.staticEnabled() && Date.now() >= recentBackoffUntil) {
        const st = await fetchStaticJson(`/s/v1/browse/recent-${list}.json`, {
          timeoutMs, onFail: () => { recentBackoffUntil = Date.now() + RECENT_BACKOFF_MS; },
        });
        if (st.ok && Array.isArray(st.data.items)) data = st.data;
      }
      if (!data && this.enabled()) {
        data = await this.getJson("/v1/query", { ...params, ...audienceParams({ kidsAge, isKids, includeAdult: includeAdult === true }) }, { timeoutMs });
      }
      const items = data && Array.isArray(data.items) ? data.items : [];
      try { this.seedImdbIds(items); } catch (_) { /* optional cache warm */ }
      return items.map((item) => {
        const row = this.toTmdbRow(item);
        return row && { ...row.t, _digitalDate: typeof item.digitalDate === "string" ? item.digitalDate : "" };
      }).filter(Boolean);
    },

    /**
     * Translates a Mood v2.1 recipe + effective filters into `/v1/query` params.
     * Respects `companies[]`/`networks[]` (bails out if multiple companies/networks cannot be OR'd),
     * scopes `isAnime=1` strictly to anime-only moods, and preserves per-media lens genre constraints.
     */
    moodQueryParams(mood, eff, rules, { page = 1, limit = 40, nowMs = Date.now(), sources = null } = {}) {
      const m = mood && typeof mood === "object" ? mood : {};
      const f = eff && typeof eff === "object" ? eff : {};
      const kids = !!(rules && rules.kids);
      const kidsAge = host.viewer.kidsAge();

      // Support both singular and array company/network recipes; bail out on multi-brand moods so
      // we never return unscoped rows that bypass brand filtering.
      const companies = [...new Set([
        ...(Number(f.company) > 0 ? [Number(f.company)] : []),
        ...(Number(m.company) > 0 ? [Number(m.company)] : []),
        ...(Array.isArray(m.companies) ? m.companies.map(Number).filter((n) => n > 0) : []),
      ])];
      const networks = [...new Set([
        ...(Number(f.network) > 0 ? [Number(f.network)] : []),
        ...(Number(m.network) > 0 ? [Number(m.network)] : []),
        ...(Array.isArray(m.networks) ? m.networks.map(Number).filter((n) => n > 0) : []),
      ])];
      if (companies.length > 1 || networks.length > 1 || (companies.length && networks.length)) {
        return null;
      }

      const media = f.type === "movie" ? "movie"
        : (f.type === "series" || f.type === "tv" || f.type === "anime") ? "tv"
        : (networks.length && !companies.length ? "tv" : "all");

      const rawLenses = Array.isArray(m.lenses) && m.lenses.length ? m.lenses : null;
      const activeLenses = rawLenses
        ? rawLenses.filter((l) => {
          if (!l) return false;
          if (media !== "all" && l.media !== media) return false;
          if (kids && l.adultOnly) return false;
          if (!kids && l.kidsOnly) return false;
          return true;
        })
        : null;
      if (rawLenses && !activeLenses.length) return null;

      const fGen = extractGenreMap(f.genres);
      const mGen = extractGenreMap(m.genres);
      let inc = [...fGen.req];
      let anyGenres = Array.isArray(f.anyGenres) && f.anyGenres.length
        ? f.anyGenres.map(Number).filter((n) => n > 0)
        : [];
      const excSet = new Set([
        ...fGen.neg,
        ...mGen.neg,
        ...(Array.isArray(f.excludeGenres) ? f.excludeGenres.map(Number) : []),
        ...(Array.isArray(m.excludeGenres) ? m.excludeGenres.map(Number) : []),
      ].filter((n) => n > 0));

      let commonReq = [];
      if (!inc.length && !anyGenres.length) {
        if (activeLenses && activeLenses.length) {
          const perLensReq = activeLenses.map((l) => extractGenreMap(l.genres).req);
          const perLensPool = activeLenses.map((l, idx) => {
            const lAny = Array.isArray(l.anyGenres) ? l.anyGenres.map(Number).filter((n) => n > 0) : [];
            return [...new Set([...perLensReq[idx], ...lAny])];
          });
          commonReq = perLensReq[0].filter((g) => perLensReq.every((arr) => arr.includes(g)));
          if (commonReq.length) {
            inc = [...commonReq];
          } else if (perLensPool.every((pool) => pool.length > 0)) {
            anyGenres = [...new Set(perLensPool.flat())];
          }
          const perLensExc = activeLenses.map((l) => new Set([
            ...extractGenreMap(l.genres).neg,
            ...(Array.isArray(l.excludeGenres) ? l.excludeGenres.map(Number).filter((n) => n > 0) : []),
          ]));
          for (const g of perLensExc[0]) {
            if (perLensExc.every((set) => set.has(g))) excSet.add(g);
          }
        } else {
          if (mGen.req.length) inc = [...mGen.req];
          else if (Array.isArray(m.anyGenres) && m.anyGenres.length) {
            anyGenres = m.anyGenres.map(Number).filter((n) => n > 0);
          }
        }
      }
      // The genres the viewer picked in the grid come on top of the Mood's own. With films and series together only a
      // genre both sides number alike can be asked for; moodRowFits checks the rest.
      const vGen = extractGenreMap(f.viewerGenres);
      const vReq = genresForMedia(vGen.req, media, sources);
      for (const g of vGen.neg) excSet.add(g);
      for (const g of [...fGen.req, ...vReq]) excSet.delete(g);
      const exc = [...excSet];

      const subgenres = Array.isArray(m.subgenres) ? m.subgenres.filter(Boolean) : [];
      // Strictly scope isAnime=1 only for true anime moods (not mixed moods that merely add AniList as a bonus source)
      const isAnimeMood = m.id === "anime-vibes" || f.type === "anime";
      const isGemMood = m.obscurity === "gems"
        || Number(m.maxVotes || f.maxVotes) > 0
        || (Array.isArray(activeLenses) && activeLenses.some((l) => Number(l && l.maxVotes) > 0));

      let sort = "popular";
      if (f.sort === "newest") sort = "newest";
      else if (f.sort === "az") sort = "az";
      else if (isGemMood) sort = "gem";
      else if (f.sort === "rated") sort = "score";
      const ascDefault = sort === "az";
      const dir = f.reverse ? (ascDefault ? "desc" : "asc") : (ascDefault ? "asc" : "desc");

      const p = {
        media,
        sort,
        dir,
        page: Math.max(1, Math.min(20, Math.floor(Number(page) || 1))),
        limit: Math.max(1, Math.min(60, Math.floor(Number(limit) || 40))),
        hasImdb: "1",
        include: "overview",
        ...audienceParams({ kidsAge, isKids: kids, includeAdult: moodAllowsAdult(rules, kids, kidsAge) }),
      };

      if (isAnimeMood) p.isAnime = "1";
      if (inc.length || vReq.length) p.genres = [...new Set([...inc, ...vReq])].join(",");
      if (!inc.length && anyGenres.length) p.anyGenres = [...new Set(anyGenres)].join(",");
      if (exc.length) p.excludeGenres = [...new Set(exc)].join(",");
      if (subgenres.length && m.id !== "anime-vibes") p.subgenres = subgenres.slice(0, 8).join(",");
      if (Array.isArray(f.languages) && f.languages.length) p.languages = f.languages.join(",");
      else if (Array.isArray(m.languages) && m.languages.length) p.languages = m.languages.join(",");
      if (Array.isArray(f.decades) && f.decades.length) p.decades = f.decades.join(",");
      else if (Array.isArray(m.decades) && m.decades.length) p.decades = m.decades.join(",");
      if (Number(f.rating || m.rating) > 0) {
        const r = Math.max(Number(f.rating) || 0, Number(m.rating) || 0);
        p.minScore = String(Math.min(950, Math.round(r * 100)));
      }
      const minAgeDays = Number(m.minAgeDays || f.minAgeDays) || 0;
      if (minAgeDays > 0) p.releasedBefore = isoDaysOffset(-minAgeDays, nowMs);
      else if (!f.unreleased) p.releasedBefore = isoDaysOffset(0, nowMs);
      if (Number(f.recentDays || m.recentDays) > 0) {
        p.releasedAfter = isoDaysOffset(-Number(f.recentDays || m.recentDays), nowMs);
      }
      const len = f.length || m.length || "any";
      if (media === "movie" && len !== "any") {
        if (len === "short") p.runtimeMax = "89";
        else if (len === "medium") { p.runtimeMin = "90"; p.runtimeMax = "150"; }
        else if (len === "long") p.runtimeMin = "151";
      } else if (media === "tv" && len === "short") {
        p.runtimeMax = "35";
      } else if (media === "all" && len === "short") {
        // Upper bound in SQL so 2-hour movies aren't fetched; _passesMoodLensRules enforces <= 35 for TV
        p.runtimeMax = "89";
      }
      const needLensKw = !subgenres.length && !commonReq.length && activeLenses
        && activeLenses.some((l) => l.keepKeywords && Array.isArray(l.keywords) && l.keywords.length);
      const lensKw = needLensKw
        ? activeLenses.flatMap((l) => (Array.isArray(l.keywords) ? l.keywords : []))
        : [];
      const incKw = [...new Set([
        ...(Array.isArray(f.keywords) ? f.keywords : []),
        ...(Array.isArray(m.keywords) ? m.keywords : []),
        ...lensKw,
      ].map(Number).filter((n) => n > 0))];
      if (incKw.length && !subgenres.length) p.keywords = incKw.slice(0, 10).join(",");
      const excKw = [...new Set([...(Array.isArray(f.excludeKeywords) ? f.excludeKeywords : []), ...(Array.isArray(m.excludeKeywords) ? m.excludeKeywords : [])])];
      if (excKw.length) p.excludeKeywords = excKw.slice(0, 10).join(",");
      if (companies.length === 1) p.company = String(companies[0]);
      if (networks.length === 1) p.network = String(networks[0]);
      const awards = [...new Set([...(Array.isArray(f.awards) ? f.awards : []), ...(Array.isArray(m.awards) ? m.awards : [])].filter(Boolean))];
      if (awards.length) p.awards = awards.slice(0, 8).join(",");
      const srcMat = f.sourceMaterial || m.sourceMaterial;
      if (Array.isArray(srcMat) && srcMat.length) p.sourceMaterial = srcMat.slice(0, 6).join(",");
      else if (typeof srcMat === "string" && srcMat.trim()) p.sourceMaterial = srcMat.trim();
      return p;
    },

    /**
     * Enforces per-media lens constraints (object & array `genres`, `excludeGenres`, `anyGenres`,
     * `adultOnly`/`kidsOnly`, `rating`, and `keepKeywords`) from explicit `mood.lenses` on every
     * catalog row so lens-backed moods never leak off-mood titles.
     */
    _passesMoodLensRules(row, mood, { kids = false } = {}) {
      const lenses = mood && Array.isArray(mood.lenses) ? mood.lenses : null;
      if (!lenses || !lenses.length) return true;
      const matching = lenses.filter((l) => {
        if (!l || l.media !== row.media) return false;
        if (kids && l.adultOnly) return false;
        if (!kids && l.kidsOnly) return false;
        return true;
      });
      if (!matching.length) return false;
      const gids = new Set((row.t && Array.isArray(row.t.genre_ids) ? row.t.genre_ids : []).map(Number));
      const kwSet = new Set((row.t && Array.isArray(row.t._kwIds) ? row.t._kwIds : []).map(Number));
      const subSet = new Set((row.t && Array.isArray(row.t._subgenres) ? row.t._subgenres : []).map((s) => String(s).toLowerCase()));
      const moodSubs = Array.isArray(mood.subgenres) ? mood.subgenres.map((s) => String(s).toLowerCase()) : [];
      const score = Number(row.t && row.t.vote_average) || 0;
      const runtime = Number(row.t && row.t._runtime) || 0;
      return matching.some((l) => {
        const lg = extractGenreMap(l.genres);
        if (lg.neg.some((g) => gids.has(g))) return false;
        if (Array.isArray(l.excludeGenres) && l.excludeGenres.some((g) => gids.has(Number(g)))) return false;
        if (lg.req.length && !lg.req.every((g) => gids.has(g))) return false;
        if (Array.isArray(l.anyGenres) && l.anyGenres.length && !l.anyGenres.some((g) => gids.has(Number(g)))) return false;
        if (Number(l.rating) > 0 && score > 0 && score < Number(l.rating)) return false;
        const lLen = l.length || (mood && mood.length) || "any";
        if (lLen !== "any") {
          if (!(runtime > 0)) return false;
          if (row.media === "movie") {
            if (lLen === "short" && runtime > 89) return false;
            if (lLen === "medium" && (runtime < 90 || runtime > 150)) return false;
            if (lLen === "long" && runtime < 151) return false;
          } else if (row.media === "tv") {
            if (lLen === "short" && runtime > 35) return false;
          }
        }
        if (l.keepKeywords && Array.isArray(l.keywords) && l.keywords.length) {
          const kwHit = l.keywords.some((k) => kwSet.has(Number(k)));
          const subHit = moodSubs.length > 0 && moodSubs.some((s) => subSet.has(s));
          if (!kwHit && !subHit) return false;
        }
        return true;
      });
    },

    async fetchMoodCandidates(mood, eff, rules, { deadline = Date.now() + 4500, limit = 40, check = () => {}, sources = null } = {}) {
      if (!this.enabled()) return [];
      const rem = Math.max(500, Math.min(QUERY_TIMEOUT_MS, Number(deadline) - Date.now()));
      const params = this.moodQueryParams(mood, eff, rules, { limit, sources });
      if (!params) return [];
      const data = await this.getJson("/v1/query", params, { timeoutMs: rem });
      check();
      if (!data || !Array.isArray(data.items) || !data.items.length) return [];
      const kids = !!(rules && rules.kids);
      const rows = [];
      for (const item of data.items) {
        const row = this.toTmdbRow(item, { lensId: "catalog" });
        if (!row) continue;
        if (!this.moodRowFits(row, mood, eff, { kids, sources })) continue;
        if (rules && sources && typeof sources.candidateEligible === "function" && !sources.candidateEligible(row, rules)) {
          continue;
        }
        rows.push(row);
      }
      return rows;
    },

    /**
     * What a description search asks for besides the words: the Mood's hard rules only. The genres, keywords and
     * subgenres Vera guessed from the same words are left out (the description says it better), but a subgenre the
     * viewer picked by hand stays. Returns null when a rule is longer than the Worker takes: a shortened rule would
     * let a title through, so there's no search then.
     */
    moodSearchFilters(mood, eff, rules, { sources = null, nowMs = Date.now() } = {}) {
      const m = mood && typeof mood === "object" ? mood : {};
      const f = eff && typeof eff === "object" ? eff : {};
      const picked = Array.isArray(m.manualKeys) && m.manualKeys.includes("subgenres") && Array.isArray(m.subgenres)
        ? m.subgenres.filter(Boolean) : [];
      const p = this.moodQueryParams(m, f, rules, { nowMs, sources });
      if (!p || picked.length > 8) return null;
      for (const key of ["sort", "dir", "page", "limit", "include", "genres", "anyGenres", "keywords"]) delete p[key];
      if (!picked.length) delete p.subgenres;

      // Genres every title must have: the grid's own and the Mood's "only" genres.
      const asked = genresForMedia([...extractGenreMap(f.viewerGenres).req, ...extractGenreMap(m.genres).req], p.media, sources);
      if (asked.length) p.genres = asked.slice(0, 8).join(",");
      if (String(p.excludeGenres || "").split(",").length > 10) return null;
      const badKeywords = new Set([...(Array.isArray(f.excludeKeywords) ? f.excludeKeywords : []), ...(Array.isArray(m.excludeKeywords) ? m.excludeKeywords : [])]);
      if (badKeywords.size > 10) return null;
      if (String(p.languages || "").split(",").length > 8 || String(p.decades || "").split(",").length > 20) return null;
      return p;
    },

    /** The rules the Worker can't check on a catalog row: the Mood's lenses, its length per media (a short series is
     *  35 minutes, a short film 89) and the grid's own genres. */
    moodRowFits(row, mood, eff, { kids = false, sources = null } = {}) {
      const m = mood && typeof mood === "object" ? mood : {};
      const f = eff && typeof eff === "object" ? eff : {};
      const length = (f.length && f.length !== "any" ? f.length : m.length) || "any";
      const lenses = Array.isArray(m.lenses) && m.lenses.length ? m.lenses : [{ media: "movie" }, { media: "tv" }];
      if (!this._passesMoodLensRules(row, { ...m, length, lenses }, { kids })) return false;
      const gids = new Set(row.t.genre_ids);
      return extractGenreMap(f.viewerGenres).req.every((g) => gids.has(g)
        || (row.media === "tv" && !!sources && typeof sources.mapGenreToTv === "function" && gids.has(sources.mapGenreToTv(g))));
    },

    /**
     * Titles that fit a Mood's description, best first, from the Worker's vector and keyword search.
     * Sends the description and the Mood's rules, nothing about the viewer. The caller decides whether it may
     * (`veraVectors.maySend`).
     * @returns {Promise<Array|null>} [] when the search worked and nothing fits; null when there was no search
     *  (off, down, over budget, not possible): the caller keeps what it has. A row's `vectorRank` is its place in
     *  the Worker's list (1 is the best).
     */
    moodSearchEpoch() { return moodSearchEpoch; },

    async fetchMoodSearch(description, mood, eff, rules, { deadline = Date.now() + QUERY_TIMEOUT_MS, check = () => {}, sources = null } = {}) {
      const epoch = moodSearchEpoch;
      const text = veraVectors ? veraVectors.text(description) : "";
      const base = getEndpoint();
      const fn = getFetch();
      if (!text || !base || !fn || (rules && rules.kids)) return null;
      const filters = this.moodSearchFilters(mood, eff, rules, { sources });
      if (!filters) return null;
      const body = JSON.stringify({ v: 1, description: text, filters, limit: veraVectors.TOP_K });

      const kept = moodAnswers.get(body);
      let items = kept && Date.now() - kept.at < MOOD_SEARCH_TTL ? kept.items : null;
      if (!items) {
        if (Date.now() < moodQuietUntil) return null;
        let task = moodInFlight.get(body);
        if (!task) {
          task = this._askMoodSearch(`${base}${MOOD_SEARCH_PATH}`, fn, body, Math.max(500, Math.min(QUERY_TIMEOUT_MS, Number(deadline) - Date.now())))
            .finally(() => { if (moodInFlight.get(body) === task) moodInFlight.delete(body); });
          moodInFlight.set(body, task);
        }
        items = await task;
        check();
        if (epoch !== moodSearchEpoch) return null;
      }
      if (!items) return null;
      const rows = [];
      // (leadWith counts on each title being here once)
      const seen = new Set();
      for (const [i, item] of items.entries()) {
        const row = this.toTmdbRow(item, { lensId: "description" });
        if (!row || seen.has(row.key)) continue;
        seen.add(row.key);
        row.source = "description";
        row.vectorRank = i + 1;
        // (the Worker's SQL already applied every excluded keyword: moodSearchFilters never shortens that list)
        row.kwAuthoritative = true;
        if (!this.moodRowFits(row, mood, eff, { kids: false, sources })) continue;
        if (rules && sources && typeof sources.candidateEligible === "function" && !sources.candidateEligible(row, rules)) continue;
        rows.push(row);
      }
      return rows;
    },

    /** One request; the items, or null when it failed. Never touches the catalog's own cooldown. */
    async _askMoodSearch(url, fn, body, timeoutMs) {
      const epoch = moodSearchEpoch;
      const startedAt = Date.now();
      const failed = (reason, data = null) => {
        if (epoch !== moodSearchEpoch) return null;
        // (our own deadline isn't the service's fault: the next search may go out)
        if (reason !== "deadline") moodQuietUntil = Date.now() + (MOOD_QUIET[reason] || COOLDOWN_MS);
        noteMoodSearch({ ok: false, reason, ms: Date.now() - startedAt, generation: (data && data.generation) || null });
        return null;
      };
      try {
        const res = await fn(url, {
          method: "POST",
          headers: { Accept: "application/json", "Content-Type": "application/json" },
          body,
          signal: makeSignal(timeoutMs),
        });
        if (!res) return failed("no answer");
        if (res.status === 404 || res.status === 405) return failed("missing");
        if (res.status === 429) return failed("rate");
        if (!res.ok) return failed(`http ${res.status}`);
        const data = await res.json();
        if (epoch !== moodSearchEpoch) return null;
        if (!data || data.ok !== true || !Array.isArray(data.items)) return failed(String((data && data.reason) || "bad answer").slice(0, 40), data);
        noteMoodSearch({ ok: true, mode: data.mode || null, ms: Date.now() - startedAt, counts: data.counts || null, generation: data.generation || null });
        // (a degraded answer had only one of its two lists: good for now, asked again next time)
        if (data.mode === "hybrid") {
          moodAnswers.set(body, { at: Date.now(), items: data.items });
          while (moodAnswers.size > MOOD_SEARCH_KEEP) moodAnswers.delete(moodAnswers.keys().next().value);
        }
        return data.items;
      } catch (err) {
        return failed(isAbortOrTimeout(err) ? "deadline" : "network");
      }
    },

    /** Account switch, or a viewer taking their consent back: nothing they described stays in memory. */
    forgetMoodSearches() {
      moodSearchEpoch += 1;
      moodQuietUntil = 0;
      forYouQuietUntil = 0;
      forYouDisabledUntil = 0;
      moodAnswers.clear();
      moodInFlight.clear();
      titleIntelGen += 1;
      titleIntelCache.clear();
      titleIntelInFlight.clear();
      staticShardGen += 1;
      staticShardCache.clear();
      staticShardInFlight.clear();
      franchiseEvidenceById.clear();
      moodSearches.length = 0;
    },

    /**
     * Multi-cluster taste-centroid vector retrieval for For You (`POST /v1/for-you/search`).
     * Sends only catalog IDs + weights (no profile name, no text), never for kids profiles,
     * and returns [] on any failure or quiet cooldown so For You never stalls.
     */
    async fetchForYouVectors({ media, seeds, negIds = [], exclude = [], limit = 40, timeoutMs = 3200, onFailure = null, includeAdult = undefined } = {}) {
      const m = media === "tv" || media === "series" ? "tv" : "movie";
      if (!getEndpoint() || !getFetch()) return [];
      const now = Date.now();
      if (now < forYouDisabledUntil) return [];
      const fail = () => { if (typeof onFailure === "function") onFailure(); };
      if (!this.enabled(now) || now < forYouQuietUntil) { fail(); return []; }
      if (!Array.isArray(seeds) || !seeds.length) return [];
      const maxSeeds = (veraVectors && veraVectors.FORYOU_MAX_SEEDS) || 24;
      const maxNeg = (veraVectors && veraVectors.FORYOU_MAX_NEG) || 16;
      const cleanSeeds = [];
      for (const s of seeds) {
        const id = Number(s && s.tmdbId);
        const w = Number(s && s.w);
        if (!Number.isInteger(id) || id <= 0 || !Number.isFinite(w) || w <= 0) continue;
        cleanSeeds.push({ id: `${m}:${id}`, w: Math.max(1, Math.min(1000, Math.round(w))) });
        if (cleanSeeds.length >= maxSeeds) break;
      }
      if (!cleanSeeds.length) return [];
      const cleanIds = (arr, cap) => {
        const out = [], seen = new Set();
        for (const raw of Array.isArray(arr) ? arr : []) {
          const id = Number(raw);
          if (!Number.isInteger(id) || id <= 0 || seen.has(id)) continue;
          seen.add(id);
          out.push(`${m}:${id}`);
          if (out.length >= cap) break;
        }
        return out;
      };
      const payload = {
        v: 1,
        media: m,
        seeds: cleanSeeds,
        negIds: cleanIds(negIds, maxNeg),
        limit: Math.max(1, Math.min(40, Math.floor(Number(limit) || 40))),
      };
      if (!host.viewer.isKids() && !(host.viewer.kidsAge() > 0) && (includeAdult === undefined ? viewerAllowsAdult() : includeAdult === true)) {
        payload.filters = { includeAdult: true };
      }
      const cleanExcl = cleanIds(exclude, 250);
      if (cleanExcl.length) payload.exclude = cleanExcl;
      const body = JSON.stringify(payload);
      let data = null;
      try {
        const res = await getFetch()(`${getEndpoint()}${FORYOU_SEARCH_PATH}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body,
          signal: makeSignal(timeoutMs),
        });
        if (!res) { forYouQuietUntil = Date.now() + COOLDOWN_MS; fail(); return []; }
        if (res.status === 404 || res.status === 405) { forYouDisabledUntil = Date.now() + MOOD_QUIET.missing; return []; }
        if (res.status === 429 || res.status >= 500 || !res.ok) { forYouQuietUntil = Date.now() + COOLDOWN_MS; fail(); return []; }
        data = await res.json().catch(() => null);
      } catch (err) {
        forYouQuietUntil = Date.now() + (isAbortOrTimeout(err) ? 30 * 1000 : COOLDOWN_MS);
        fail();
        return [];
      }
      if (!data || !data.ok) {
        const why = data && data.reason;
        if (why === "disabled") {
          forYouDisabledUntil = Date.now() + MOOD_QUIET.disabled;
          return [];
        }
        forYouQuietUntil = Date.now() + COOLDOWN_MS;
        fail();
        return [];
      }
      const items = Array.isArray(data.items) ? data.items : [];
      try { this.seedImdbIds(items); } catch (_) { /* optional cache warm */ }
      return items.map((it) => neighborRow(it)).filter((row) => row && row._media === m);
    },

    /** The last searches' outcome, time, candidate counts and index version (no description, nothing about the viewer). */
    moodSearchLog() {
      return moodSearches.map((e) => ({ ...e }));
    },

    /**
     * Batch-enriches queued `veraTags.warm()` jobs in 1 single `/v1/titles?ids=...` request.
     * Returns a Map keyed by `"movie/<tmdbId>" | "tv/<tmdbId>"` for matched titles.
     * Deliberately omits fake creator IDs so real TMDB `[personId, name]` taste signals stay clean.
     */
    async enrichBatch(jobs, { tagsMax = 12 } = {}) {
      const out = new Map();
      if ((!this.enabled() && !this.staticEnabled()) || !Array.isArray(jobs) || !jobs.length) return out;
      const ids = [];
      const seen = new Set();
      for (const j of jobs.slice(0, 60)) {
        if (!j || !j.tmdbId) continue;
        const media = j.type === "movie" ? "movie" : "tv";
        const cid = `${media}:${Number(j.tmdbId)}`;
        if (seen.has(cid)) continue;
        seen.add(cid);
        ids.push(cid);
      }
      if (!ids.length) return out;
      let map = null;
      // Small batches (<= 3) resolve from static title shards; larger batches keep 1 single /v1/titles request.
      if (this.staticEnabled() && ids.length <= 3) {
        const staticMap = {};
        let staticOk = true;
        const results = await Promise.all(ids.map((cid) => fetchStaticJson(`/s/v1/t/${shardOf(cid, 12)}.json`, { timeoutMs: BATCH_TIMEOUT_MS })));
        for (let i = 0; i < ids.length; i++) {
          if (!results[i].ok) { staticOk = false; break; }
          const hit = results[i].data[ids[i]];
          if (hit) staticMap[ids[i]] = hit;
        }
        if (staticOk) map = staticMap;
      }
      if (!map) {
        if (!this.enabled()) return out;
        const data = await this.getJson("/v1/titles", { ids: ids.join(",") }, { timeoutMs: BATCH_TIMEOUT_MS });
        map = data && data.items && typeof data.items === "object" ? data.items : null;
      }
      if (!map) return out;

      const items = Object.values(map);
      if (items.length) this.seedImdbIds(items);
      const now = Date.now();
      for (const j of jobs.slice(0, 60)) {
        if (!j || !j.tmdbId) continue;
        const media = j.type === "movie" ? "movie" : "tv";
        const cid = `${media}:${Number(j.tmdbId)}`;
        const hit = map[cid] || (j.imdbId ? map[j.imdbId] : null);
        if (!hit) continue;
        const tags = [...new Set([
          ...(Array.isArray(hit.subgenres) ? hit.subgenres : []),
          ...(Array.isArray(hit.tags) ? hit.tags : []),
        ])].slice(0, tagsMax);
        out.set(`${media}/${Number(j.tmdbId)}`, {
          at: now,
          net: hit.net || "",
          netId: Number(hit.netId) || 0,
          year: hit.year ? String(hit.year) : "",
          tags,
          kwIds: Array.isArray(hit.kwIds) ? hit.kwIds.slice(0, 8) : [],
          catalog: 1,
        });
      }
      return out;
    },

    /** Fetches a movie's original release year by IMDb ID from static title shards (or `/v1/titles?ids=<tt>`). */
    async fetchFilmYear(imdbId) {
      const id = String(imdbId || "");
      if (!/^tt\d+$/.test(id)) return 0;
      if (this.staticEnabled()) {
        const st = await fetchStaticJson(`/s/v1/t/${shardOf(id, 12)}.json`, { timeoutMs: 2500 });
        if (st.ok) {
          const hit = st.data[id];
          if (!hit || (hit.media && hit.media !== "movie")) return 0;
          const m = /(19\d\d|20\d\d)/.exec(String(hit.releaseDate || hit.year || ""));
          return m ? Number(m[1]) : 0;
        }
      }
      if (!this.enabled()) return 0;
      const data = await this.getJson("/v1/titles", { ids: id }, { timeoutMs: 2500 });
      const map = data && data.items && typeof data.items === "object" ? data.items : null;
      const hit = map && (map[id] || Object.values(map).find((x) => x && x.imdbId === id));
      if (!hit || (hit.media && hit.media !== "movie")) return 0;
      const m = /(19\d\d|20\d\d)/.exec(String(hit.releaseDate || hit.year || ""));
      return m ? Number(m[1]) : 0;
    },

    /**
     * Fetches Layer 2 precomputed cross-DB neighbors (hydrated live from D1 by the Worker so
     * release dates, vote counts, and kids/age gates are always fresh).
     * Calls optional `onFailure()` on transient network/5xx/timeout errors and while the client is cooling
     * down after one (NOT on 404 or when no endpoint is configured), so callers like `moreLike` never
     * permanently cache an incomplete answer.
     */
    async fetchNeighbors(media, tmdbId, opts = {}) {
      return (await this._neighborLists(media, tmdbId, { ...opts, semantic: false })).neighbors;
    },

    /**
     * The same single request, answering with both lists: `neighbors` (Layer 2) and `semantic` (close in what
     * they're about and how they feel, `_semanticSim` 0..1000). `semantic` is [] when the server has it off; when
     * it should have had one and couldn't read it, `onFailure` is called, as for a failed request.
     */
    async fetchNeighborLists(media, tmdbId, opts = {}) {
      return this._neighborLists(media, tmdbId, { ...opts, semantic: true });
    },

    async _neighborLists(media, tmdbId, { kidsAge = 0, isKids = false, includeAdult = viewerAllowsAdult(), sameMedia = false, limit = 18, timeoutMs = 3000, onFailure = null, semantic = false } = {}) {
      const none = { neighbors: [], semantic: [] };
      if ((!getEndpoint() && !getStaticEndpoint()) || !getFetch()) return none;
      const m = media === "tv" || media === "series" ? "tv" : "movie";
      const id = Number(tmdbId);
      if (!Number.isInteger(id) || id <= 0) return none;
      const lim = Math.max(1, Math.min(24, Math.floor(Number(limit) || 18)));
      const rowsOf = (list, extra) => {
        const out = [];
        for (const n of Array.isArray(list) ? list : []) {
          const row = neighborRow(n);
          if (row && (!sameMedia || row._media === m)) {
            out.push({ ...row, ...extra(n) });
            if (out.length >= lim) break;
          }
        }
        return out;
      };
      // Default audience reads free static shards (`CatalogStaticSpec.lean`); kids/maxAge/18+ stay on live D1.
      if (isDefaultAudience({ kidsAge, isKids, includeAdult: includeAdult === true }) && this.staticEnabled()) {
        const cid = `${m}:${id}`;
        const st = await fetchStaticJson(`/s/v1/nb/${shardOf(cid, 12)}.json`, { timeoutMs });
        if (st.ok) {
          const entry = st.data[cid];
          if (!entry) return none;
          if (!semantic || Array.isArray(entry.semantic)) {
            return {
              neighbors: rowsOf(entry.neighbors, (n) => ({
                _catalogSim: Number(n.sim) || 0,
                _catalogWhy: Array.isArray(n.why) ? n.why.filter(Boolean) : [],
                _catalogRel: n.rel || null,
              })),
              semantic: semantic ? rowsOf(entry.semantic, (n) => ({ _semanticSim: Number(n.sim) || 0 })) : [],
            };
          }
        }
      }
      if (!getEndpoint()) return none;
      if (!this.enabled()) {
        if (typeof onFailure === "function") onFailure();
        return none;
      }
      const params = {
        limit: lim,
        ...audienceParams({ kidsAge, isKids, includeAdult: includeAdult === true }),
      };
      if (sameMedia) params.media = m;
      if (semantic) params.semantic = "1";
      const res = await this.getJsonStatus(`/v1/neighbors/${m}:${id}`, params, { timeoutMs });
      if (!res.ok) {
        if (res.failed && typeof onFailure === "function") onFailure();
        return none;
      }
      const data = res.data || {};
      // (null: the Worker has a semantic list for this title and couldn't read it; no key at all: it has the list off)
      if (semantic && data.semantic === null && typeof onFailure === "function") onFailure();
      return {
        neighbors: rowsOf(data.neighbors, (n) => ({
          _catalogSim: Number(n.sim) || 0,
          _catalogWhy: Array.isArray(n.why) ? n.why.filter(Boolean) : [],
          _catalogRel: n.rel || null,
        })),
        semantic: semantic ? rowsOf(data.semantic, (n) => ({ _semanticSim: Number(n.sim) || 0 })) : [],
      };
    },

    /** Synchronous RAM lookup of cached `/v1/title/:id` intelligence (returns null on miss/expiry). */
    cachedTitleIntel(media, idOrImdb, { episodes = false } = {}) {
      const raw = String(idOrImdb || "").trim();
      const pathId = /^(?:tt\d{5,12}|(?:movie|tv):\d+)$/.test(raw)
        ? raw
        : `${media === "tv" || media === "series" ? "tv" : "movie"}:${Number(raw)}`;
      if (!/^(?:tt\d{5,12}|(?:movie|tv):\d+)$/.test(pathId)) return null;
      const keys = episodes ? [`${pathId}:ep`] : [pathId, `${pathId}:ep`];
      for (const k of keys) {
        const hit = titleIntelCache.get(k);
        if (hit && Date.now() - hit.at < TITLE_INTEL_TTL) return hit.title;
      }
      return null;
    },

    /**
     * Static-only title intelligence lookup (RAM -> static `/s/v1/t/` shard) that NEVER falls back
     * to the dynamic Worker. Used by the default-audience Catalog Fast Path so genre/title/collectionId
     * metadata is ready on cold opens while coalescing on `staticInFlight` with About's `t` shard.
     */
    async fetchTitleIntelStatic(media, idOrImdb, { timeoutMs = 2000 } = {}) {
      const cached = this.cachedTitleIntel(media, idOrImdb);
      if (cached) return cached;
      if (!this.staticEnabled() || !getFetch()) return null;
      const raw = String(idOrImdb || "").trim();
      const pathId = /^(?:tt\d{5,12}|(?:movie|tv):\d+)$/.test(raw)
        ? raw
        : `${media === "tv" || media === "series" ? "tv" : "movie"}:${Number(raw)}`;
      if (!/^(?:tt\d{5,12}|(?:movie|tv):\d+)$/.test(pathId)) return null;
      const gen = titleIntelGen;
      const st = await fetchStaticJson(`/s/v1/t/${shardOf(pathId, 12)}.json`, { timeoutMs });
      if (!st.ok) return null;
      const rawTitle = st.data[pathId];
      if (!rawTitle || typeof rawTitle !== "object") return null;
      const title = { ...rawTitle };
      if (titleIntelGen === gen) {
        if (titleIntelCache.has(pathId)) titleIntelCache.delete(pathId);
        titleIntelCache.set(pathId, { at: Date.now(), title });
        while (titleIntelCache.size > TITLE_INTEL_KEEP) titleIntelCache.delete(titleIntelCache.keys().next().value);
        const tt = (typeof title.imdbId === "string" && /^tt\d+$/.test(title.imdbId) && title.imdbId) || (/^tt\d+$/.test(pathId) ? pathId : "");
        if (tt && veraSearch && typeof veraSearch.rememberTitleIdentity === "function" && Array.isArray(title.namesakes)) {
          try {
            veraSearch.rememberTitleIdentity(tt, {
              media: title.media === "tv" ? "tv" : "movie",
              year: Number(title.year) || 0,
              releaseDate: typeof title.releaseDate === "string" ? title.releaseDate : "",
              runtime: Number(title.runtime) || 0,
              net: typeof title.net === "string" ? title.net : "",
              status: typeof title.status === "string" ? title.status : "",
              namesakes: title.namesakes,
            });
          } catch (_) { /* optional picker cache */ }
        }
      }
      return title;
    },

    /** Compact identity summary (`{ year, runtime, net, status, namesakes }`) from `/v1/title/:id` for picker disambiguation. */
    async fetchTitleIdentity(media, idOrImdb, { timeoutMs = 1500 } = {}) {
      const title = await this.fetchTitleIntel(media, idOrImdb, { timeoutMs });
      if (!title || typeof title !== "object") return null;
      const namesakes = Array.isArray(title.namesakes)
        ? title.namesakes
          .filter((n) => n && typeof n === "object")
          .map((n) => ({
            id: typeof n.id === "string" ? n.id : "",
            year: Number(n.year) || 0,
            runtime: Number(n.runtime) || 0,
            net: typeof n.net === "string" ? n.net : "",
          }))
          .filter((n) => n.year > 0 || n.id)
        : null;
      return {
        imdbId: typeof title.imdbId === "string" ? title.imdbId : "",
        media: title.media === "tv" ? "tv" : "movie",
        year: Number(title.year) || 0,
        releaseDate: typeof title.releaseDate === "string" ? title.releaseDate : "",
        runtime: Number(title.runtime) || 0,
        net: typeof title.net === "string" ? title.net : "",
        status: typeof title.status === "string" ? title.status : "",
        namesakes,
      };
    },

    /**
     * Fetches full Layer 2 title intelligence (multi-DB scores, awards, sourceMaterial, relations,
     * namesakes, and optional TV `episodeCurve` from R2) for Title Detail or Series Intelligence views.
     * Serves fresh RAM hits even during cooldown, coalesces concurrent requests, guards against
     * post-clear cache repopulation, and reports transient/cooldown failures via `onFailure`.
     */
    async fetchTitleIntel(media, idOrImdb, { episodes = false, timeoutMs = 3500, onFailure = null } = {}) {
      const raw = String(idOrImdb || "").trim();
      const pathId = /^tt\d{5,12}$/.test(raw)
        ? raw
        : `${media === "tv" || media === "series" ? "tv" : "movie"}:${Number(raw)}`;
      if (!/^(?:tt\d{5,12}|(?:movie|tv):\d+)$/.test(pathId)) return null;
      const key = episodes ? `${pathId}:ep` : pathId;
      const hit = titleIntelCache.get(key);
      if (hit && Date.now() - hit.at < TITLE_INTEL_TTL) return hit.title;
      if (hit) titleIntelCache.delete(key);
      if ((!getEndpoint() && !getStaticEndpoint()) || !getFetch()) return null;
      if (!this.enabled() && !this.staticEnabled()) {
        if (typeof onFailure === "function") onFailure();
        return null;
      }
      if (titleIntelInFlight.has(key)) {
        const res = await titleIntelInFlight.get(key);
        if (res.failed && typeof onFailure === "function") onFailure();
        return res.title;
      }
      const gen = titleIntelGen;
      const fetchOne = async () => {
        if (this.staticEnabled()) {
          const st = await fetchStaticJson(`/s/v1/t/${shardOf(pathId, 12)}.json`, { timeoutMs });
          if (st.ok) {
            const rawTitle = st.data[pathId];
            if (!rawTitle) return { title: null, failed: false };
            const title = { ...rawTitle };
            const epKey = title.catalogId || title.id;
            if (episodes && title.media === "tv" && epKey) {
              const ep = await fetchStaticJson(`/s/v1/ep/${shardOf(epKey, 10)}.json`, { timeoutMs });
              if (!ep.ok) {
                // Fail open to Worker if episode shard failed.
                if (this.enabled()) {
                  const w = await this.getJsonStatus(`/v1/title/${pathId}`, { episodes: "1" }, { timeoutMs });
                  return w.ok ? { title: (w.data && w.data.title) || null, failed: false } : { title: null, failed: !!w.failed };
                }
                return { title: null, failed: true };
              }
              title.episodeCurve = Object.prototype.hasOwnProperty.call(ep.data, epKey) ? ep.data[epKey] : null;
            }
            return { title, failed: false };
          }
        }
        if (!getEndpoint()) return { title: null, failed: true };
        if (!this.enabled()) return { title: null, failed: true };
        const res = await this.getJsonStatus(`/v1/title/${pathId}`, episodes ? { episodes: "1" } : {}, { timeoutMs });
        if (!res.ok) return { title: null, failed: !!res.failed };
        return { title: (res.data && res.data.title) || null, failed: false };
      };
      const p = fetchOne()
        .then((res) => {
          const title = res.title;
          if (title && titleIntelGen === gen) {
            if (titleIntelCache.has(key)) titleIntelCache.delete(key);
            titleIntelCache.set(key, { at: Date.now(), title });
            while (titleIntelCache.size > TITLE_INTEL_KEEP) titleIntelCache.delete(titleIntelCache.keys().next().value);
            const tt = (typeof title.imdbId === "string" && /^tt\d+$/.test(title.imdbId) && title.imdbId) || (/^tt\d+$/.test(pathId) ? pathId : "");
            if (tt && veraSearch && typeof veraSearch.rememberTitleIdentity === "function" && Array.isArray(title.namesakes)) {
              try {
                veraSearch.rememberTitleIdentity(tt, {
                  media: title.media === "tv" ? "tv" : "movie",
                  year: Number(title.year) || 0,
                  releaseDate: typeof title.releaseDate === "string" ? title.releaseDate : "",
                  runtime: Number(title.runtime) || 0,
                  net: typeof title.net === "string" ? title.net : "",
                  status: typeof title.status === "string" ? title.status : "",
                  namesakes: title.namesakes,
                });
              } catch (_) { /* optional picker cache */ }
            }
          }
          return res;
        })
        .catch(() => ({ title: null, failed: true }))
        .finally(() => { if (titleIntelInFlight.get(key) === p) titleIntelInFlight.delete(key); });
      titleIntelInFlight.set(key, p);
      const out = await p;
      if (out.failed && typeof onFailure === "function") onFailure();
      return out.title;
    },

    /**
     * Fetches ordered franchise / collection entries by collectionId (`tvdb:8116`, `86311`, `vera:...`)
     * OR by title ID (`tt0417299`, `tv:246`, `movie:953`) with fail-closed kids/maxAge filtering.
     * Reports transient/cooldown failures via `onFailure` (NOT 404 misses or unconfigured endpoint).
     */
    async fetchFranchise(collectionOrTitleId, { onFailure = null, ...opts } = {}) {
      const { collection, failed } = await this.fetchFranchiseOutcome(collectionOrTitleId, opts);
      if (failed && typeof onFailure === "function") onFailure();
      return collection;
    },

    /**
     * What the last default-audience `fetchFranchise` of this title rested on (`CatalogStaticSpec.FranchiseEvidence`).
     * "unavailable" when it wasn't asked.
     */
    franchiseEvidence(titleId) {
      return franchiseEvidenceById.get(String(titleId || "").trim()) || "unavailable";
    },

    /**
     * `fetchFranchise` with what its answer rests on: `{ collection, failed, evidence }`.
     *   - "built": a franchise came back
     *   - "staticMiss": the static `frt` shard was read and doesn't have the title
     *   - "unbuildable": there is an entry, but nothing usable in it (or two shards disagree)
     *   - "notFoundByWorker": the Worker answered 404
     *   - "unavailable": nobody could be asked, or it failed
     */
    async fetchFranchiseOutcome(collectionOrTitleId, { kidsAge = 0, isKids = false, includeAdult = viewerAllowsAdult(), timeoutMs = 2000 } = {}) {
      const cid = String(collectionOrTitleId || "").trim();
      const isTitleLookup = /^(?:tt\d{5,12}|(?:movie|tv):\d+)$/.test(cid);
      const defaultAudience = isDefaultAudience({ kidsAge, isKids, includeAdult: includeAdult === true });
      const gen = titleIntelGen;
      const settle = (evidence, collection = null, failed = false) => {
        if (isTitleLookup && defaultAudience && gen === titleIntelGen) {
          franchiseEvidenceById.delete(cid);
          franchiseEvidenceById.set(cid, evidence);
          while (franchiseEvidenceById.size > STATIC_SHARD_KEEP) franchiseEvidenceById.delete(franchiseEvidenceById.keys().next().value);
        }
        return { collection, failed, evidence };
      };
      if ((!getEndpoint() && !getStaticEndpoint()) || !getFetch()) return settle("unavailable");
      if (!cid || cid.length > 64) return settle("unavailable");
      if (defaultAudience && this.staticEnabled()) {
        // Direct `/s/v1/fr/<shard>.json` shortcut when cached title intel already carries a canonical
        // (non-`tmdb_col:`) `collectionId`, skipping the `/s/v1/frt/` hop (`CatalogStaticSpec.directFranchiseTry`).
        let hasDirectCid = false;
        if (isTitleLookup) {
          const cached = this.cachedTitleIntel(null, cid);
          const directCid = cached && typeof cached.collectionId === "string" ? cached.collectionId.trim() : "";
          if (directCid && !directCid.startsWith("tmdb_col:")) {
            hasDirectCid = true;
            const directFr = await fetchStaticJson(`/s/v1/fr/${shardOf(directCid, 10)}.json`, { timeoutMs });
            if (directFr.ok) {
              const directData = Object.prototype.hasOwnProperty.call(directFr.data, directCid) ? directFr.data[directCid] : null;
              if (directData && Array.isArray(directData.items)) return settle("built", directData);
            }
          }
        }
        let targetCid = cid;
        let mappedByFrt = false;
        let staticFailed = false;
        if (isTitleLookup || cid.startsWith("tmdb_col:")) {
          const frt = await fetchStaticJson(`/s/v1/frt/${shardOf(cid, 10)}.json`, { timeoutMs });
          if (!frt.ok) {
            staticFailed = true;
          } else {
            const mapped = Object.prototype.hasOwnProperty.call(frt.data, cid) ? frt.data[cid] : null;
            if (typeof mapped === "string" && mapped.trim()) {
              targetCid = mapped.trim();
              mappedByFrt = true;
            } else if (isTitleLookup) {
              // (a title whose own shard names a collection isn't a clean miss)
              return settle(hasDirectCid || mapped !== null ? "unbuildable" : "staticMiss");
            }
          }
        }
        if (!staticFailed) {
          const fr = await fetchStaticJson(`/s/v1/fr/${shardOf(targetCid, 10)}.json`, { timeoutMs });
          if (fr.ok) {
            const data = Object.prototype.hasOwnProperty.call(fr.data, targetCid) ? fr.data[targetCid] : null;
            if (data && Array.isArray(data.items)) return settle("built", data);
            // If `frt` mapped this title to a canonical cid that isn't in `fr`, a build boundary skewed
            // the two cached shards — fail open to the dynamic Worker instead of returning "no franchise".
            if (!mappedByFrt) return settle("unbuildable");
          }
        }
      }
      if (!getEndpoint() || !this.enabled()) return settle("unavailable", null, true);
      const res = await this.getJsonStatus(
        `/v1/franchise/${encodeURIComponent(cid)}`,
        audienceParams({ kidsAge, isKids, includeAdult: includeAdult === true }),
        { timeoutMs },
      );
      if (!res.ok) return settle(res.status === 404 ? "notFoundByWorker" : "unavailable", null, !!res.failed);
      const data = res.data;
      return data && Array.isArray(data.items) ? settle("built", data) : settle("unbuildable");
    },
  };
}
