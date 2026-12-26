#!/usr/bin/env node
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { runInNewContext } from "node:vm";
import { CREDENTIAL_KEYS, LOCAL_SECRET_SETTINGS, SHAREABLE_CREDENTIAL_KEYS } from "../core/credentials.js";
import { veraAdultTitleMarked } from "../core/adult-safety.js";
import { createAccountSession } from "../sync/session.js";

const DAY = 86400000;
const DEFAULT_NOW = Date.parse("2026-12-01T00:00:00Z");
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const GENERIC_GENRES = new Set([18, 35]); // Drama (18), Comedy (35)

function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function round4(v) {
  return Math.round(v * 10000) / 10000;
}

function isoDateDaysAgo(now, days) {
  return new Date(now - days * DAY).toISOString().slice(0, 10);
}

function isoTsDaysAgo(now, days) {
  return new Date(now - days * DAY).toISOString();
}

function createPinnedDate(fixedNow) {
  const RealDate = Date;
  function PinnedDate(...args) {
    if (!new.target) return new RealDate(fixedNow).toString();
    return args.length === 0 ? new RealDate(fixedNow) : new RealDate(...args);
  }
  Object.setPrototypeOf(PinnedDate, RealDate);
  PinnedDate.prototype = RealDate.prototype;
  PinnedDate.now = () => fixedNow;
  PinnedDate.parse = RealDate.parse;
  PinnedDate.UTC = RealDate.UTC;
  return PinnedDate;
}

export function canonicalStem(title) {
  const s = String(title || "").toLowerCase()
    .replace(/^(?:the|a|an)\s+/, "")
    .split(/\s*(?::| - | – | — )\s*/)[0]
    .replace(/\s+(?:part\s*)?(?:\d+|ii|iii|iv|v|vi|vii|viii|ix|x)$/i, "")
    .replace(/[^a-z0-9\s]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return s.length >= 4 ? s : null;
}

function normalizeTmdbCandidate(item, kind) {
  const dt = kind === "movie"
    ? (item.release_date || item.primary_release_date || "")
    : (item.first_air_date || item.release_date || "");
  return {
    id: item.id,
    title: item.title || item.name || "",
    name: item.name || item.title || "",
    poster_path: item.poster_path || `/p${item.id}.jpg`,
    genre_ids: Array.isArray(item.genre_ids) ? item.genre_ids : (Array.isArray(item.g) ? item.g : []),
    release_date: kind === "movie" ? dt : (item.release_date || ""),
    first_air_date: kind === "tv" ? dt : (item.first_air_date || ""),
    adult: !!item.adult,
    vote_average: Number(item.vote_average) || 0,
    vote_count: Number(item.vote_count) || 0,
    popularity: Number(item.popularity) || 0,
    original_language: item.original_language || item.lang || "",
    overview: item.overview || "",
  };
}

function lookupScoped(table, kind, tmdbId) {
  if (!table || typeof table !== "object") return undefined;
  const scoped = `${kind}/${tmdbId}`;
  if (Object.prototype.hasOwnProperty.call(table, scoped)) return table[scoped];
  if (table[kind] && typeof table[kind] === "object" && Object.prototype.hasOwnProperty.call(table[kind], String(tmdbId))) {
    return table[kind][String(tmdbId)];
  }
  if (Object.prototype.hasOwnProperty.call(table, String(tmdbId))) return table[String(tmdbId)];
  return undefined;
}

function matchGenreFilter(itemGenres, rawFilter, exclude = false) {
  if (rawFilter === undefined || rawFilter === null || rawFilter === "") return true;
  const text = String(rawFilter).trim();
  if (!text) return true;
  const set = new Set((itemGenres || []).map(Number));
  const isAnd = text.includes(",");
  const wanted = text.split(isAnd ? "," : "|").map((s) => Number(s.trim())).filter(Number.isFinite);
  if (!wanted.length) return true;
  if (exclude) return isAnd ? !wanted.every((g) => set.has(g)) : !wanted.some((g) => set.has(g));
  return isAnd ? wanted.every((g) => set.has(g)) : wanted.some((g) => set.has(g));
}

function createTmdbMock(tmdb = {}) {
  return async (path, params = {}) => {
    let m;
    if ((m = path.match(/^find\/(tt\d+)$/))) {
      const entry = tmdb.find && tmdb.find[m[1]];
      if (!entry) return { movie_results: [], tv_results: [] };
      if (Array.isArray(entry.movie_results) || Array.isArray(entry.tv_results)) {
        return {
          movie_results: clone(entry.movie_results || []),
          tv_results: clone(entry.tv_results || []),
        };
      }
      const kind = entry.kind === "tv" || entry.type === "series" ? "tv" : "movie";
      const rec = {
        id: entry.id,
        genre_ids: entry.genre_ids || entry.g || [],
        original_language: entry.original_language || entry.lang || "",
      };
      return {
        movie_results: kind === "movie" ? [rec] : [],
        tv_results: kind === "tv" ? [rec] : [],
      };
    }
    if ((m = path.match(/^(movie|tv)\/(\d+)\/recommendations$/))) {
      const kind = m[1], id = m[2];
      const raw = lookupScoped(tmdb.recs, kind, id);
      const list = Array.isArray(raw) ? raw : ((raw && Array.isArray(raw.results) ? raw.results : []));
      const page = Math.max(1, Number(params.page) || 1);
      const slice = list.slice((page - 1) * 20, page * 20).map((item) => normalizeTmdbCandidate(item, kind));
      return { results: slice };
    }
    if ((m = path.match(/^(movie|tv)\/(\d+)\/external_ids$/))) {
      const kind = m[1], id = m[2];
      const val = lookupScoped(tmdb.externalIds, kind, id);
      const imdbId = typeof val === "string" ? val : (val && val.imdb_id) || null;
      return { imdb_id: imdbId };
    }
    if ((m = path.match(/^discover\/(movie|tv)$/))) {
      const kind = m[1];
      const discover = tmdb.discover || {};
      const poolRaw = discover[kind] || (kind === "tv" ? discover.series : null) || [];
      const includeAdult = params.include_adult !== false && params.include_adult !== "false";
      const langFilter = params.with_original_language
        ? String(params.with_original_language).split("|").map((s) => s.trim()).filter(Boolean)
        : null;
      const excludeLang = params.without_original_language
        ? String(params.without_original_language).split("|").map((s) => s.trim()).filter(Boolean)
        : null;
      const gteDate = params["primary_release_date.gte"] || params["first_air_date.gte"] || params["release_date.gte"] || "";
      const lteDate = params["primary_release_date.lte"] || params["first_air_date.lte"] || params["release_date.lte"] || "";
      const minVotes = params["vote_count.gte"] !== undefined && params["vote_count.gte"] !== ""
        ? Number(params["vote_count.gte"]) : null;
      const maxVotes = params["vote_count.lte"] !== undefined && params["vote_count.lte"] !== ""
        ? Number(params["vote_count.lte"]) : null;
      const minRating = params["vote_average.gte"] !== undefined && params["vote_average.gte"] !== ""
        ? Number(params["vote_average.gte"]) : null;

      const filtered = poolRaw
        .map((item) => normalizeTmdbCandidate(item, kind))
        .filter((item) => {
          if (!includeAdult && item.adult) return false;
          if (!matchGenreFilter(item.genre_ids, params.with_genres, false)) return false;
          if (!matchGenreFilter(item.genre_ids, params.without_genres, true)) return false;
          if (langFilter && !langFilter.includes(item.original_language)) return false;
          if (excludeLang && excludeLang.includes(item.original_language)) return false;
          const dt = kind === "movie" ? item.release_date : item.first_air_date;
          if (gteDate && (!dt || dt < String(gteDate))) return false;
          if (lteDate && (!dt || dt > String(lteDate))) return false;
          if (minVotes !== null && item.vote_count < minVotes) return false;
          if (maxVotes !== null && item.vote_count > maxVotes) return false;
          if (minRating !== null && item.vote_average < minRating) return false;
          return true;
        });

      const sortBy = String(params.sort_by || "popularity.desc");
      filtered.sort((a, b) => {
        if (sortBy === "vote_average.desc") {
          return (b.vote_average - a.vote_average) || (b.vote_count - a.vote_count) || (b.id - a.id);
        }
        if (sortBy === "vote_count.desc") {
          return (b.vote_count - a.vote_count) || (b.popularity - a.popularity) || (b.id - a.id);
        }
        if (sortBy === "primary_release_date.desc" || sortBy === "first_air_date.desc") {
          const da = kind === "movie" ? a.release_date : a.first_air_date;
          const db = kind === "movie" ? b.release_date : b.first_air_date;
          if (db !== da) return db < da ? -1 : 1;
          return (b.popularity - a.popularity) || (b.id - a.id);
        }
        return (b.popularity - a.popularity) || (b.vote_count - a.vote_count) || (b.id - a.id);
      });

      const page = Math.max(1, Number(params.page) || 1);
      return {
        results: filtered.slice((page - 1) * 20, page * 20),
        total_results: filtered.length,
        total_pages: Math.ceil(filtered.length / 20),
      };
    }
    if ((m = path.match(/^(movie|tv)\/(\d+)$/))) {
      return clone(lookupScoped(tmdb.details, m[1], m[2]) || {});
    }
    throw new Error(`Unexpected TMDB path in offline benchmark: ${path}`);
  };
}

function buildMetadataIndices(tmdb = {}) {
  const imdbIndex = new Map();
  const tmdbByKey = new Map();
  const pickNum = (val, fallback) => (val !== undefined && val !== null && Number.isFinite(Number(val)) ? Number(val) : fallback);

  const recordTmdb = (kind, meta) => {
    if (!meta || meta.id == null) return;
    const key = `${kind}/${meta.id}`;
    const prev = tmdbByKey.get(key) || {};
    const dt = kind === "movie"
      ? (meta.release_date || meta.primary_release_date || prev.date || "")
      : (meta.first_air_date || meta.release_date || prev.date || "");
    tmdbByKey.set(key, {
      id: Number(meta.id),
      kind,
      title: meta.title || meta.name || prev.title || "",
      original_language: meta.original_language || meta.lang || prev.original_language || "",
      date: dt || prev.date || "",
      adult: !!(meta.adult || prev.adult),
      vote_average: pickNum(meta.vote_average, prev.vote_average ?? 0),
      vote_count: pickNum(meta.vote_count, prev.vote_count ?? 0),
      popularity: pickNum(meta.popularity, prev.popularity ?? 0),
      genre_ids: (Array.isArray(meta.genre_ids) && meta.genre_ids.length ? meta.genre_ids : null)
        || (Array.isArray(meta.g) && meta.g.length ? meta.g : null)
        || prev.genre_ids || [],
    });
  };

  const recordImdb = (imdbId, meta, kind) => {
    if (meta && meta.id != null) recordTmdb(kind, meta);
    if (!imdbId || !/^tt\d+$/.test(imdbId)) return;
    const prev = imdbIndex.get(imdbId) || {};
    const dt = kind === "movie"
      ? (meta.release_date || meta.primary_release_date || prev.date || "")
      : (meta.first_air_date || meta.release_date || prev.date || "");
    imdbIndex.set(imdbId, {
      title: meta.title || meta.name || prev.title || "",
      original_language: meta.original_language || meta.lang || prev.original_language || "",
      date: dt || prev.date || "",
      adult: !!(meta.adult || prev.adult),
      vote_average: pickNum(meta.vote_average, prev.vote_average ?? 0),
      vote_count: pickNum(meta.vote_count, prev.vote_count ?? 0),
      popularity: pickNum(meta.popularity, prev.popularity ?? 0),
      genre_ids: (Array.isArray(meta.genre_ids) && meta.genre_ids.length ? meta.genre_ids : null)
        || (Array.isArray(meta.g) && meta.g.length ? meta.g : null)
        || prev.genre_ids || [],
      kind: kind || prev.kind || "",
    });
  };

  const imdbForTmdb = (kind, id) => {
    const val = lookupScoped(tmdb.externalIds, kind, id);
    return typeof val === "string" ? val : (val && val.imdb_id) || null;
  };

  if (tmdb.find) {
    for (const [imdbId, entry] of Object.entries(tmdb.find)) {
      if (Array.isArray(entry.movie_results) && entry.movie_results[0]) recordImdb(imdbId, entry.movie_results[0], "movie");
      else if (Array.isArray(entry.tv_results) && entry.tv_results[0]) recordImdb(imdbId, entry.tv_results[0], "tv");
      else if (entry && typeof entry === "object") recordImdb(imdbId, entry, entry.kind === "tv" || entry.type === "series" ? "tv" : "movie");
    }
  }
  if (tmdb.recs) {
    const scanList = (kind, list) => {
      for (const item of Array.isArray(list) ? list : []) {
        if (!item || item.id == null) continue;
        recordImdb(imdbForTmdb(kind, item.id), item, kind);
      }
    };
    for (const [k, v] of Object.entries(tmdb.recs)) {
      if (k === "movie" || k === "tv") {
        for (const list of Object.values(v || {})) scanList(k, list);
      } else {
        const kind = k.startsWith("tv/") ? "tv" : "movie";
        scanList(kind, Array.isArray(v) ? v : v && v.results);
      }
    }
  }
  if (tmdb.discover) {
    for (const [k, list] of Object.entries(tmdb.discover)) {
      const kind = k === "tv" || k === "series" ? "tv" : "movie";
      for (const item of Array.isArray(list) ? list : []) {
        if (!item || item.id == null) continue;
        recordImdb(imdbForTmdb(kind, item.id), item, kind);
      }
    }
  }
  return { imdbIndex, tmdbByKey };
}

export function createSandbox(pluginSource, profile, extraSettings = null, catalogFetch = null) {
  const now = typeof profile.now === "string" ? Date.parse(profile.now) : (Number(profile.now) || DEFAULT_NOW);
  const viewerId = profile.viewerId || "bench";
  const stremioId = profile.stremioId || null;
  const storage = new Map();
  const storeData = Object.create(null);

  const seedState = () => {
    storage.clear();
    for (const k of Object.keys(storeData)) delete storeData[k];
    if (profile.localStorage && typeof profile.localStorage === "object") {
      for (const [k, v] of Object.entries(profile.localStorage)) {
        storage.set(k, typeof v === "string" ? v : JSON.stringify(v));
      }
    }
    if (profile.signals && typeof profile.signals === "object") {
      const signalKey = stremioId ? `${viewerId}:${stremioId}` : String(viewerId);
      const map = {};
      for (const [id, rec] of Object.entries(profile.signals)) {
        const seenAt = rec.seenAt ?? (rec.seenAgoDays != null ? now - rec.seenAgoDays * DAY : (rec.seen ? now - 2 * DAY : 0));
        const openAt = rec.openAt ?? (rec.openAgoDays != null ? now - rec.openAgoDays * DAY : (rec.opens ? now - 2 * DAY : 0));
        const dismissedAt = rec.dismissedAt ?? (rec.dismissedAgoDays != null ? now - rec.dismissedAgoDays * DAY : 0);
        const entry = {
          type: rec.type || "movie",
          name: rec.name || "",
          seen: Number(rec.seen) || 0,
          seenAt,
          opens: Number(rec.opens) || 0,
          dwellMs: Number(rec.dwellMs) || 0,
          openAt,
        };
        if (dismissedAt > 0) entry.dismissedAt = dismissedAt;
        map[id] = entry;
      }
      storage.set("vera.forYouSignals", JSON.stringify({ v: 1, byViewer: { [signalKey]: map } }));
    }
    if (profile.store && typeof profile.store === "object") {
      for (const [k, v] of Object.entries(profile.store)) {
        storeData[k] = v && typeof v === "object" && "v" in v && "t" in v ? clone(v) : { t: now, v: clone(v) };
      }
    }
  };
  seedState();

  const keyStart = pluginSource.indexOf("  function borrowedKeys()");
  const keyEnd = pluginSource.indexOf("  // Slower TV boxes:", keyStart);
  const sliceStart = pluginSource.indexOf("  const veraWatch = {");
  const sliceEnd = pluginSource.indexOf("\n  const api = {", sliceStart);
  if (keyStart < 0 || keyEnd <= keyStart) throw new Error("Plugin file missing borrowedKeys() section");
  if (sliceStart < 0 || sliceEnd <= sliceStart) throw new Error("Plugin file missing veraWatch..api section");

  const ctx = {
    URL,
    Date: createPinnedDate(now),
    Math,
    JSON,
    Promise,
    Number,
    Set,
    Map,
    Array,
    Object,
    String,
    Boolean,
    RegExp,
    Error,
    TypeError,
    RangeError,
    Uint8Array,
    Int32Array,
    ArrayBuffer,
    encodeURIComponent,
    decodeURIComponent,
    isFinite,
    isNaN,
    parseInt,
    parseFloat,
    atob,
    btoa,
    AbortSignal,
    TextEncoder,
    TextDecoder,
    performance,
    setTimeout,
    clearTimeout,
    log: () => {},
    fetch: async () => {
      throw new Error("Offline benchmark forbids network fetch");
    },
    ...(catalogFetch ? {
      CATALOG_ENDPOINT: "https://catalog.invalid",
      fetch: catalogFetch,
      // More Like This runs as a new adult viewer with no hidden titles.
      api: { phone: { veraKeep: async (titles) => titles } },
    } : {}),
    settings: {
      tmdbKey: "bench-tmdb-key",
      veraOpenRouterKey: "",
      veraAiModel: "",
      tvdbKey: "",
      ...(profile.settings || {}),
      ...(extraSettings || {}),
    },
    localStorage: {
      getItem: (k) => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => { storage.set(k, String(v)); },
      removeItem: (k) => { storage.delete(k); },
    },
    store: {
      data: storeData,
      get: (k, fallback) => (Object.prototype.hasOwnProperty.call(storeData, k) ? clone(storeData[k].v) : fallback),
      set: (k, v) => {
        if (v == null) delete storeData[k];
        else storeData[k] = { t: now, v: clone(v) };
      },
    },
    viewers: {
      current: () => ({ id: viewerId, stremioId }),
      key: (k) => `${viewerId}:${k}`,
    },
    cloudSync: {
      auth: () => ({ id: "bench-account" }),
      isSignedOutKey: () => false,
    },
    stats: {
      device: () => "bench-device",
    },
    veraStremio: {
      on: () => !!stremioId,
    },
    viewerLibrary: {
      raw: () => new Map((profile.library || []).map((item) => [item._id, item])),
      mine: () => true,
      on: () => false,
      shared: () => false,
    },
    viewerProgress: {
      get: () => null,
      finished: () => false,
    },
    // (what the slice reads from before it: the credential manifest and the account session its parts register with)
    CREDENTIAL_KEYS,
    SHAREABLE_CREDENTIAL_KEYS,
    LOCAL_SECRET_SETTINGS,
    accountSession: createAccountSession({ readAuth: () => null }),
    // (the 18+ rule the lists share with Play)
    veraAdultTitleMarked,
  };

  const code = `${pluginSource.slice(keyStart, keyEnd)}\n${pluginSource.slice(sliceStart, sliceEnd)}\n({ veraSearch, veraWatch, veraCatalog: typeof veraCatalog !== "undefined" ? veraCatalog : null, veraAi: typeof veraAi !== "undefined" ? veraAi : null, veraTags: typeof veraTags !== "undefined" ? veraTags : null, veraMood: typeof veraMood !== "undefined" ? veraMood : null, veraTaste: typeof veraTaste !== "undefined" ? veraTaste : null })`;
  const { veraSearch, veraWatch, veraCatalog, veraAi, veraTags, veraMood, veraTaste } = runInNewContext(code, ctx);
  veraWatch.ready = async () => {};
  veraSearch.get = createTmdbMock(profile.tmdb);
  if (veraTags) {
    veraTags.warm = () => {};
    veraTags.fetchTitleTags = async () => null;
  }
  if (veraTaste && typeof veraTaste.tasteWeight === "function" && typeof veraSearch.tasteWeight !== "function") {
    veraSearch.tasteWeight = veraTaste.tasteWeight.bind(veraTaste);
  }
  if (typeof veraSearch.warmForYouTags === "function") veraSearch.warmForYouTags = () => {};
  if (typeof veraSearch.fetchTitleTags === "function") veraSearch.fetchTitleTags = async () => null;
  if (veraAi && typeof veraAi.scheduleSettingsRefresh === "function") {
    veraAi.scheduleSettingsRefresh = () => {};
  }

  const reset = () => {
    seedState();
    veraWatch.forget();
    if (veraSearch && typeof veraSearch.imdbMem === "object") veraSearch.imdbMem = null;
    if (veraMood && veraMood.moodRowsInFlight && typeof veraMood.moodRowsInFlight.clear === "function") {
      veraMood.moodRowsInFlight.clear();
    }
    if (veraSearch && veraSearch.moodRowsInFlight && typeof veraSearch.moodRowsInFlight.clear === "function") {
      veraSearch.moodRowsInFlight.clear();
    }
    if (veraAi) {
      if (veraAi.breakers && typeof veraAi.breakers.clear === "function") veraAi.breakers.clear();
      if (veraAi.cooldowns && typeof veraAi.cooldowns.clear === "function") veraAi.cooldowns.clear();
    }
  };

  return { veraSearch, veraWatch, veraCatalog, veraAi, veraTags, store: ctx.store, localStorage: ctx.localStorage, viewers: ctx.viewers, now, viewerId, stremioId, reset };
}

function inferTargetLang(profile, imdbIndex) {
  if (profile.targetLang !== undefined) return profile.targetLang;
  const counts = new Map();
  let total = 0;
  for (const item of profile.library || []) {
    if (!item || !item.state || !item.state.lastWatched) continue;
    const meta = imdbIndex.get(item._id);
    const lang = meta && meta.original_language;
    if (!lang) continue;
    total++;
    counts.set(lang, (counts.get(lang) || 0) + 1);
  }
  if (!total) return null;
  const topNonEn = [...counts.entries()]
    .filter(([lang]) => lang && lang !== "en")
    .sort((a, b) => b[1] - a[1])[0];
  if (!topNonEn || topNonEn[1] / total < 0.15) return null;
  return topNonEn[0];
}

function median(nums) {
  if (!nums.length) return 0;
  const sorted = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const val = sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  return Math.round(val * 100) / 100;
}

// ---- Objective RecSys Metric Helpers ----

function normalizeDistribution(map) {
  let sum = 0;
  for (const v of map.values()) sum += v;
  const out = new Map();
  if (!(sum > 0)) return out;
  for (const [k, v] of map.entries()) {
    if (v > 0) out.set(k, v / sum);
  }
  return out;
}

function addEqualPerTitleGenres(dist, genreIds, weight = 1) {
  const uniq = [...new Set((genreIds || []).map(Number).filter(Number.isFinite))];
  if (!uniq.length || !(weight > 0)) return false;
  const share = weight / uniq.length;
  for (const g of uniq) dist.set(g, (dist.get(g) || 0) + share);
  return true;
}

function buildUserTasteDistributions(library, imdbIndex, veraWatch, veraSearch, viewerId, now) {
  const marks = veraWatch.marks(viewerId);
  const byType = { movie: new Map(), series: new Map() };
  const allGenres = new Map();
  const allLangs = new Map();
  const distinctiveGenres = new Set();

  for (const item of library || []) {
    if (!item || (item.type !== "movie" && item.type !== "series")) continue;
    const meta = imdbIndex.get(item._id);
    if (!meta) continue;
    let tw = 0;
    const watched = !!(item.state && item.state.lastWatched);
    if (watched) {
      const e = veraWatch.engaged(item, now, marks);
      if (!(e > 0)) continue;
      const ageDays = Math.max(0, now - (Date.parse(item.state.lastWatched) || 0)) / DAY;
      tw = typeof veraSearch.tasteWeight === "function"
        ? veraSearch.tasteWeight(e, ageDays, 180)
        : e * 0.5 ** (ageDays / 180);
      for (const g of meta.genre_ids || []) {
        const gn = Number(g);
        if (Number.isFinite(gn) && !GENERIC_GENRES.has(gn)) distinctiveGenres.add(gn);
      }
    } else if (!item.removed && !item.temp) {
      const savedTs = Date.parse(item._mtime || item._ctime || item.mtime || item.ctime || 0) || 0;
      const ageDays = savedTs ? Math.max(0, now - savedTs) / DAY : 30;
      tw = 0.45 * 0.5 ** (ageDays / 180);
    }
    if (!(tw > 0)) continue;
    addEqualPerTitleGenres(byType[item.type], meta.genre_ids, tw);
    addEqualPerTitleGenres(allGenres, meta.genre_ids, tw);
    if (meta.original_language) {
      allLangs.set(meta.original_language, (allLangs.get(meta.original_language) || 0) + tw);
    }
  }

  return {
    pByType: {
      movie: normalizeDistribution(byType.movie),
      series: normalizeDistribution(byType.series),
    },
    pAll: normalizeDistribution(allGenres),
    langAll: normalizeDistribution(allLangs),
    distinctiveGenres,
  };
}

function steckKlDivergence(p, q, alpha = 0.01) {
  let kl = 0;
  for (const [g, pg] of p.entries()) {
    if (!(pg > 0)) continue;
    const qg = q.get(g) || 0;
    const qSmooth = (1 - alpha) * qg + alpha * pg;
    kl += pg * Math.log(pg / qSmooth);
  }
  return Math.max(0, kl);
}

function computeStemMetrics(items) {
  const top20 = (items || []).slice(0, 20);
  if (!top20.length) return { maxSameStem: 0, adjacentStemCollisions: 0 };
  const stems = top20.map((x) => canonicalStem(x && x.name));
  let maxSameStem = 0;
  for (let i = 0; i < stems.length; i++) {
    const counts = new Map();
    const end = Math.min(stems.length, i + 4);
    for (let j = i; j < end; j++) {
      const s = stems[j];
      if (!s) continue;
      const next = (counts.get(s) || 0) + 1;
      counts.set(s, next);
      if (next > maxSameStem) maxSameStem = next;
    }
  }
  let adjacentStemCollisions = 0;
  for (let i = 0; i < stems.length; i++) {
    if (!stems[i]) continue;
    for (let j = i + 1; j < Math.min(stems.length, i + 4); j++) {
      if (stems[j] === stems[i]) adjacentStemCollisions++;
    }
  }
  return { maxSameStem, adjacentStemCollisions };
}

function computeListRecSysMetrics(list, userTaste, imdbIndex, momentumGenre = null) {
  const top20 = (list || []).slice(0, 20);
  const qByTypeRaw = { movie: new Map(), series: new Map() };
  const countByType = { movie: 0, series: 0 };
  const qAllRaw = new Map();

  let distinctiveHits = 0;
  let momentumHits = 0;
  let gemHits = 0;
  let obscureJunkLeak = 0;
  const mg = momentumGenre != null ? Number(momentumGenre) : null;

  for (const item of top20) {
    const meta = item && imdbIndex.get(item._id);
    if (!meta) continue;
    const gs = [...new Set((meta.genre_ids || []).map(Number).filter(Number.isFinite))];
    const t = item.type === "series" ? "series" : "movie";
    if (addEqualPerTitleGenres(qByTypeRaw[t], gs, 1)) countByType[t]++;
    addEqualPerTitleGenres(qAllRaw, gs, 1);

    if (userTaste.distinctiveGenres.size && gs.some((g) => !GENERIC_GENRES.has(g) && userTaste.distinctiveGenres.has(g))) {
      distinctiveHits++;
    }
    if (mg !== null && gs.includes(mg)) momentumHits++;
    if (
      meta.vote_average >= 7.6
      && meta.vote_count >= 100 && meta.vote_count <= 1500
      && meta.popularity >= 6 && meta.popularity <= 30
    ) {
      gemHits++;
    }
    if (meta.popularity < 4 && meta.vote_count < 30) obscureJunkLeak++;
  }

  // Output-type-share weighted Steck KL divergence
  let klWeighted = 0;
  let klWeightSum = 0;
  for (const t of ["movie", "series"]) {
    const p = userTaste.pByType[t];
    const q = normalizeDistribution(qByTypeRaw[t]);
    if (p.size && q.size && countByType[t] > 0) {
      klWeighted += countByType[t] * steckKlDivergence(p, q, 0.01);
      klWeightSum += countByType[t];
    }
  }
  const qAll = normalizeDistribution(qAllRaw);
  const klMiscalibration = klWeightSum > 0
    ? round4(klWeighted / klWeightSum)
    : (userTaste.pAll.size && qAll.size ? round4(steckKlDivergence(userTaste.pAll, qAll, 0.01)) : 0);

  // Normalized Shannon entropy -sum q*ln(q) / ln(G_eff)
  const gEffSet = new Set([...userTaste.pAll.keys(), ...qAll.keys()]);
  let entropy = 0;
  if (gEffSet.size > 1 && qAll.size) {
    let h = 0;
    for (const qg of qAll.values()) {
      if (qg > 0) h -= qg * Math.log(qg);
    }
    entropy = Math.min(1, Math.max(0, h / Math.log(gEffSet.size)));
  }

  let dominantShare = 0;
  for (const qg of qAll.values()) {
    if (qg > dominantShare) dominantShare = qg;
  }

  const distinctiveShare = userTaste.distinctiveGenres.size === 0
    ? null
    : (top20.length ? round4(distinctiveHits / top20.length) : 0);
  const momentumShare = mg === null
    ? null
    : (top20.length ? round4(momentumHits / top20.length) : 0);
  const gemShare = top20.length ? round4(gemHits / top20.length) : 0;
  const { maxSameStem, adjacentStemCollisions } = computeStemMetrics(top20);

  return {
    klMiscalibration,
    genreEntropy: round4(entropy),
    dominantShare: round4(dominantShare),
    distinctiveShare,
    momentumShare,
    gemShare,
    obscureJunkLeak,
    maxSameStem,
    adjacentStemCollisions,
  };
}

// ---- Offline Deterministic AI-Path Evaluation ----

function buildOfflineDecideStub(userTaste, tmdbByKey) {
  return async ({ model, questions }) => {
    const answers = {};
    for (const qKey of Object.keys(questions || {})) {
      const m = /^(m|s)_(\d+)$/.exec(qKey);
      if (!m) continue;
      const kind = m[1] === "s" ? "tv" : "movie";
      const tmdbId = Number(m[2]);
      const meta = tmdbByKey.get(`${kind}/${tmdbId}`);
      const pGenres = kind === "tv" && userTaste.pByType.series.size
        ? userTaste.pByType.series
        : (kind === "movie" && userTaste.pByType.movie.size ? userTaste.pByType.movie : userTaste.pAll);

      let gf = 0.1;
      let lf = 1;
      let quality = 0.6;
      if (meta) {
        const gs = meta.genre_ids || [];
        if (gs.length && pGenres.size) {
          gf = gs.reduce((a, g) => a + (pGenres.get(Number(g)) || 0), 0) / gs.length;
        }
        if (meta.original_language && userTaste.langAll.size) {
          lf = 0.75 + 0.5 * Math.min(1, (userTaste.langAll.get(meta.original_language) || 0) * 2);
        }
        const v = Number(meta.vote_average) || 0;
        const n = Number(meta.vote_count) || 0;
        const pop = Number(meta.popularity) || 0;
        const rating = (v * n + 6.5 * 300) / (n + 300);
        const q = Math.min(1.3, Math.max(0.15, (rating - 5) / 2.5));
        quality = q * q * Math.log10(10 + pop);
      }
      const fit = (0.05 + gf) ** 2 * lf;
      // Deterministic seeded jitter by tmdbId (never hits network or Math.random)
      const h = Math.imul((tmdbId ^ 0x9e3779b9) >>> 0, 0x85ebca6b) >>> 0;
      const jitter = (((h % 1000) / 1000) - 0.5) * 0.4;
      const base = 2.85 * Math.tanh((fit * quality) / 0.32);
      const score = round4(Math.min(3, Math.max(0, base + jitter)));
      const p0 = round4(Math.max(0, Math.min(0.6, (1.15 - score) * 0.25)));
      const confidence = round4(0.72 + ((h >>> 10) % 20) * 0.01);
      answers[qKey] = {
        type: "score",
        score,
        confidence,
        probabilities: { "0": p0 },
      };
    }
    return { ok: true, answers, modelUsed: model || "typesafe/jev-1.14" };
  };
}

async function evaluateOfflineAiPath(pluginSource, profile, library, skipIds, hiddenNames, userTaste, imdbIndex, tmdbByKey) {
  const sbAi = createSandbox(pluginSource, profile, {
    veraOpenRouterKey: "bench-offline-ai-key",
    veraAiModel: "typesafe/jev-1.14",
  });
  if (!sbAi.veraAi || typeof sbAi.veraAi.blendAndDiversifyForYou !== "function") {
    return {
      aiKlMiscalibration: null,
      aiDominantShare: null,
      aiMaxSameStem: null,
      aiAdjacentStemCollisions: null,
      aiListCount: null,
    };
  }
  sbAi.veraAi.decide = buildOfflineDecideStub(userTaste, tmdbByKey);
  const res = await sbAi.veraSearch.forYou(clone(library), [...skipIds], 30, 20, [...hiddenNames]);
  const aiList = (res && res.list) || [];
  const aiMetrics = computeListRecSysMetrics(aiList, userTaste, imdbIndex, profile.momentumGenre ?? null);
  return {
    aiKlMiscalibration: aiMetrics.klMiscalibration,
    aiDominantShare: aiMetrics.dominantShare,
    aiMaxSameStem: aiMetrics.maxSameStem,
    aiAdjacentStemCollisions: aiMetrics.adjacentStemCollisions,
    aiListCount: aiList.length,
  };
}

// ---- Cross-Row Overlap (For You + New for you + 2 synthetic pinned mood rows) ----

async function evaluateCrossRowOverlap(sb, list, fresh, userTaste) {
  if (!sb.veraSearch || typeof sb.veraSearch.moodRows !== "function") return null;
  const topGenres = [...userTaste.pAll.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([g]) => g);
  const g1 = topGenres[0] || 18;
  const g2 = topGenres[1] || topGenres[0] || 53;

  const syntheticMoods = [
    { id: "bench_mood_1", name: "Bench Mood One", line: "Top genre mood", light: "#8bc4dc", type: "all", genres: { [g1]: 1 }, rating: 0, custom: true, kidsSafe: true },
    { id: "bench_mood_2", name: "Bench Mood Two", line: "Second genre mood", light: "#efa080", type: "all", genres: { [g2]: 1 }, rating: 0, custom: true, kidsSafe: true },
  ];
  sb.store.set(sb.viewers.key("veraMoods"), {
    v: 1,
    custom: syntheticMoods,
    favorites: [],
    pinnedHome: [
      { id: "bench_mood_1", type: null, sort: "popular" },
      { id: "bench_mood_2", type: null, sort: "popular" },
    ],
  });

  sb.localStorage.setItem("dxbi.forYou", JSON.stringify({
    sig: `${sb.viewerId}|bench`,
    profile: sb.stremioId || null,
    t: sb.now,
    list: list || [],
    fresh: fresh || [],
    vera: 10,
  }));

  let moodRes = null;
  try {
    moodRes = await sb.veraSearch.moodRows();
  } catch (_) {
    return null;
  }
  const moodRows = ((moodRes && moodRes.rows) || []).slice(0, 2);
  const rowIdLists = [
    (list || []).slice(0, 15).map((x) => x && x._id).filter(Boolean),
    (fresh || []).slice(0, 15).map((x) => x && x._id).filter(Boolean),
    ...moodRows.map((r) => (r.items || []).slice(0, 15).map((x) => x && (x.id || x._id)).filter(Boolean)),
  ];
  const totalSlots = rowIdLists.reduce((a, r) => a + r.length, 0);
  if (!totalSlots) return 0;
  const uniq = new Set();
  for (const r of rowIdLists) for (const id of r) uniq.add(id);
  return round4((totalSlots - uniq.size) / totalSlots);
}

// ---- Per-Profile Benchmark Runner ----

export function resolveLibraryExclusionSet(library, tmdb = {}) {
  const libraryIds = new Set();
  for (const item of library || []) {
    if (!item || !item._id) continue;
    libraryIds.add(item._id);
    const tm = /^tmdb:(\d+)$/.exec(String(item._id));
    if (tm) {
      const kind = item.type === "series" ? "tv" : "movie";
      const val = lookupScoped(tmdb.externalIds, kind, tm[1]);
      const imdbId = typeof val === "string" ? val : (val && val.imdb_id) || null;
      if (imdbId) libraryIds.add(imdbId);
    }
  }
  return libraryIds;
}

export async function benchmarkProfile(pluginSource, profile, opts = {}) {
  const { imdbIndex, tmdbByKey } = buildMetadataIndices(profile.tmdb);
  const library = profile.library || [];
  const skipIds = profile.skipIds || profile.hiddenIds || [];
  const hiddenNames = profile.hiddenNames || [];
  const targetLang = inferTargetLang(profile, imdbIndex);

  const sb1 = createSandbox(pluginSource, profile);
  const now = sb1.now;
  const today = new Date(now).toISOString().slice(0, 10);
  const since150 = new Date(now - 150 * DAY).toISOString().slice(0, 10);

  // Full-history timed runs (3 runs on clean cache for medianMs)
  const timings = [];
  let fullRes = null;
  for (let i = 0; i < 3; i++) {
    sb1.reset();
    const t0 = performance.now();
    const r = await sb1.veraSearch.forYou(clone(library), [...skipIds], 30, 20, [...hiddenNames]);
    timings.push(performance.now() - t0);
    if (i === 0) fullRes = r;
  }

  // Determinism check in a completely independent second VM sandbox
  const sb2 = createSandbox(pluginSource, profile);
  const fullRes2 = await sb2.veraSearch.forYou(clone(library), [...skipIds], 30, 20, [...hiddenNames]);

  const list = (fullRes && fullRes.list) || [];
  const fresh = (fullRes && fullRes.fresh) || [];
  const listIds = list.map((x) => x._id);
  const freshIds = fresh.map((x) => x._id);
  const listIds2 = ((fullRes2 && fullRes2.list) || []).map((x) => x._id);
  const freshIds2 = ((fullRes2 && fullRes2.fresh) || []).map((x) => x._id);

  const deterministic = JSON.stringify(listIds) === JSON.stringify(listIds2)
    && JSON.stringify(freshIds) === JSON.stringify(freshIds2);

  // Hygiene invariants (including tmdb:<n> -> tt... resolution)
  const libraryIds = resolveLibraryExclusionSet(library, profile.tmdb);
  const hiddenSet = new Set(skipIds);
  const listSet = new Set(listIds);
  const allOutIds = [...listIds, ...freshIds];

  let watchedLeak = 0;
  let hiddenLeak = 0;
  let unreleasedLeak = 0;
  let adultLeak = 0;
  for (const id of allOutIds) {
    if (libraryIds.has(id)) watchedLeak++;
    if (hiddenSet.has(id)) hiddenLeak++;
    const meta = imdbIndex.get(id);
    if (meta) {
      if (meta.date && meta.date > today) unreleasedLeak++;
      if (meta.adult) adultLeak++;
    }
  }

  const duplicateIds = (listIds.length - listSet.size) + (freshIds.length - new Set(freshIds).size);
  const freshOverlapWithList = freshIds.filter((id) => listSet.has(id)).length;
  let freshOutOfWindow = 0;
  let freshTargetMatches = 0;
  for (const item of fresh) {
    const meta = imdbIndex.get(item._id);
    if (!meta || !meta.date || meta.date < since150 || meta.date > today) freshOutOfWindow++;
    if (targetLang && meta && meta.original_language === targetLang) freshTargetMatches++;
  }

  const freshTargetLangShare = targetLang === null
    ? null
    : (fresh.length ? round4(freshTargetMatches / fresh.length) : 0);

  // Objective RecSys metrics on deterministic top-20 list
  sb1.reset();
  const userTaste = buildUserTasteDistributions(library, imdbIndex, sb1.veraWatch, sb1.veraSearch, sb1.viewerId, now);
  const recSys = computeListRecSysMetrics(list, userTaste, imdbIndex, profile.momentumGenre ?? null);

  // Cross-row overlap using sb2 (which has clean cache populated from fullRes2)
  const crossRowOverlap = await evaluateCrossRowOverlap(sb2, list, fresh, userTaste);

  // Offline deterministic AI-path evaluation pass
  const runAi = opts.ai !== false;
  const aiMetrics = runAi
    ? await evaluateOfflineAiPath(pluginSource, profile, library, skipIds, hiddenNames, userTaste, imdbIndex, tmdbByKey)
    : { aiKlMiscalibration: null, aiDominantShare: null, aiMaxSameStem: null, aiAdjacentStemCollisions: null, aiListCount: null };

  // Leave-One-Out (LOO) holdout evaluation over engaged (>= 0.6) watched titles
  sb1.reset();
  const marks = sb1.veraWatch.marks(sb1.viewerId);
  const holdoutTargets = library.filter((item) => (
    item && /^tt\d+$/.test(item._id) && (item.type === "movie" || item.type === "series")
    && item.state && item.state.lastWatched
    && sb1.veraWatch.engaged(item, now, marks) >= 0.6
  ));

  let hit10 = 0, hit20 = 0, hit30 = 0, rrSum = 0;
  for (const target of holdoutTargets) {
    sb1.reset();
    const looLibrary = library.filter((item) => item._id !== target._id);
    const res = await sb1.veraSearch.forYou(clone(looLibrary), [...skipIds], 30, 20, [...hiddenNames]);
    const ids = ((res && res.list) || []).map((x) => x._id);
    const idx = ids.indexOf(target._id);
    if (idx >= 0) {
      if (idx < 10) hit10++;
      if (idx < 20) hit20++;
      if (idx < 30) hit30++;
      rrSum += 1 / (idx + 1);
    }
  }

  const nHoldouts = holdoutTargets.length;

  return {
    id: profile.id,
    targetLang,
    momentumGenre: profile.momentumGenre ?? null,
    holdouts: nHoldouts,
    recall10: nHoldouts ? round4(hit10 / nHoldouts) : 0,
    recall20: nHoldouts ? round4(hit20 / nHoldouts) : 0,
    recall30: nHoldouts ? round4(hit30 / nHoldouts) : 0,
    mrr: nHoldouts ? round4(rrSum / nHoldouts) : 0,
    listCount: list.length,
    freshCount: fresh.length,
    freshMovieCount: fresh.filter((x) => x.type === "movie").length,
    freshSeriesCount: fresh.filter((x) => x.type === "series").length,
    freshTargetLangShare,
    freshOverlapWithList,
    freshOutOfWindow,
    klMiscalibration: recSys.klMiscalibration,
    genreEntropy: recSys.genreEntropy,
    dominantShare: recSys.dominantShare,
    distinctiveShare: recSys.distinctiveShare,
    momentumShare: recSys.momentumShare,
    gemShare: recSys.gemShare,
    obscureJunkLeak: recSys.obscureJunkLeak,
    maxSameStem: recSys.maxSameStem,
    adjacentStemCollisions: recSys.adjacentStemCollisions,
    crossRowOverlap,
    ...aiMetrics,
    watchedLeak,
    hiddenLeak,
    unreleasedLeak,
    adultLeak,
    duplicateIds,
    deterministic,
    medianMs: median(timings),
    listIds,
    freshIds,
  };
}

function checkHygiene(p) {
  return p.watchedLeak === 0
    && p.hiddenLeak === 0
    && p.unreleasedLeak === 0
    && p.adultLeak === 0
    && p.obscureJunkLeak === 0
    && p.duplicateIds === 0
    && p.freshOverlapWithList === 0
    && p.freshOutOfWindow === 0
    && p.deterministic === true;
}

// ---- Deterministic Synthetic Fixtures (zero real/private user data) ----
// Curated non-numeric word-pair pools guarantee distinct canonical stems across unrelated titles.

const TITLE_POOLS = {
  en: {
    first: [
      "Velvet", "Cinder", "Ashen", "Cobalt", "Amber", "Obsidian", "Silver", "Crimson",
      "Hollow", "Sunken", "Quiet", "Gilded", "Frost", "Ochre", "Slate", "Tidal",
      "Briar", "Copper", "Dusk", "Verdant", "Winding", "Marble", "Linen", "Bitter",
      "Solitary", "Drifting", "Muted", "Steep", "Narrow", "Fading", "Pale", "Crowned",
      "Sable", "Rustic", "Braided", "Stony", "Looming", "Woven", "Scarlet", "Pebble",
    ],
    second: [
      "Meridian", "Harbor", "Compass", "Lantern", "Orchard", "Citadel", "Pendulum", "Canyon",
      "Archway", "Beacon", "Vesper", "Quarry", "Trellis", "Verdict", "Almanac", "Spire",
      "Causeway", "Monolith", "Ledger", "Solstice", "Crucible", "Estuary", "Kiln", "Pavilion",
      "Chalice", "Rampart", "Ferry", "Tundra", "Labyrinth", "Overture", "Viaduct", "Summit",
      "Corridor", "Relic", "Covenant", "Threshold", "Galleon", "Foundry", "Anchor", "Belfry",
    ],
  },
  ja: {
    first: [
      "Kagura", "Akatsuki", "Hoshino", "Tsubaki", "Sakura", "Kaze", "Yozora", "Shiori",
      "Haruka", "Mizu", "Aoi", "Sora", "Tatsumi", "Renji", "Hikari", "Kuro",
      "Riku", "Kiri", "Ame", "Hotaru", "Natsuki", "Shinobu", "Takumi", "Yuki",
    ],
    second: [
      "Shrine", "Blade", "Grove", "Gate", "Scroll", "Crest", "Drift", "Mirage",
      "Vow", "Bell", "Garden", "Tower", "Tide", "Wing", "Blossom", "Cloud",
      "Lantern", "Bridge", "Peak", "Echo", "Path", "Harbor", "Spire", "Star",
    ],
  },
  ko: {
    first: [
      "Busan", "Incheon", "Jeju", "Gyeongju", "Daegu", "Suwon", "Gangnam", "Mapo",
      "Seongsu", "Yeosu", "Andong", "Paju", "Ulsan", "Mokpo", "Chuncheon", "Namsan",
      "Itaewon", "Jongno", "Sinchon", "Songdo", "Gwangju", "Daejeon", "Pohang", "Sokcho",
    ],
    second: [
      "Alley", "Ferry", "Ledger", "Witness", "District", "Dossier", "Crossing", "Courtyard",
      "Echo", "Station", "Harbor", "Signal", "Precinct", "Verdict", "Bridge", "Archive",
      "Pier", "Tunnel", "Watch", "Plaza", "Tower", "Gate", "Market", "Ridge",
    ],
  },
  es: {
    first: [
      "Valle", "Puente", "Costa", "Barrio", "Sierra", "Plaza", "Puerto", "Noche",
      "Brisa", "Sendero", "Mirador", "Rincon", "Pueblo", "Lago", "Monte", "Playa",
    ],
    second: [
      "Dorado", "Nocturno", "Brava", "Gris", "Sereno", "Oculto", "Largo", "Claro",
      "Viejo", "Firme", "Alto", "Azul", "Rojo", "Hondo", "Nuevo", "Dulce",
    ],
  },
};

function createFixtureBuilder(now) {
  let seq = 0;
  const find = {};
  const externalIds = {};
  const recs = {};
  const discover = { movie: [], tv: [] };
  const usedStems = new Set();
  const cursors = { en: 0, ja: 0, ko: 0, es: 0 };

  const nextTitle = (palette = "en") => {
    const pool = TITLE_POOLS[palette] || TITLE_POOLS.en;
    const total = pool.first.length * pool.second.length;
    while (cursors[palette] < total) {
      const idx = cursors[palette]++;
      const a = pool.first[idx % pool.first.length];
      const b = pool.second[Math.floor(idx / pool.first.length) % pool.second.length];
      const title = `${a} ${b}`;
      const stem = canonicalStem(title);
      if (!stem || usedStems.has(stem) || stem === "iron bastion") continue;
      return title;
    }
    throw new Error(`Exhausted title pool for palette=${palette}`);
  };

  const addItem = ({
    imdbId,
    tmdbId,
    kind,
    title,
    palette = "en",
    allowSharedStem = false,
    genres,
    lang,
    date,
    voteAvg = 7.9,
    voteCount = 450,
    pop = 45,
    adult = false,
  }) => {
    const resolvedTitle = title || nextTitle(palette);
    const stem = canonicalStem(resolvedTitle);
    if (!allowSharedStem && stem) {
      if (usedStems.has(stem)) {
        throw new Error(`Accidental shared stem "${stem}" for synthetic title "${resolvedTitle}"`);
      }
      usedStems.add(stem);
    } else if (stem) {
      usedStems.add(stem);
    }

    const id = tmdbId || (910000 + (++seq));
    const tt = imdbId || `tt9${String(id).padStart(6, "0")}`;
    const rec = {
      id,
      title: kind === "movie" ? resolvedTitle : undefined,
      name: kind === "tv" ? resolvedTitle : undefined,
      poster_path: `/p${id}.jpg`,
      genre_ids: genres,
      release_date: kind === "movie" ? date : "",
      first_air_date: kind === "tv" ? date : "",
      adult,
      vote_average: voteAvg,
      vote_count: voteCount,
      popularity: pop,
      original_language: lang,
      overview: `Fictional synopsis for ${resolvedTitle}.`,
    };
    externalIds[`${kind}/${id}`] = tt;
    find[tt] = { id, kind, genre_ids: genres, original_language: lang };
    return { tt, id, kind, rec };
  };

  const setRecs = (kind, tmdbId, items) => {
    recs[`${kind}/${tmdbId}`] = items.map((x) => (x.rec ? x.rec : x));
  };

  return { find, externalIds, recs, discover, nextTitle, addItem, setRecs, now };
}

function buildEnCinephile(now) {
  const b = createFixtureBuilder(now);
  const library = [];
  const watchedMovies = [];
  const watchedSeries = [];

  const movieClusters = [
    [18, 878], [18, 53], [878, 53], [18, 9648], [53, 9648], [18, 878, 53],
  ];
  for (let i = 0; i < 18; i++) {
    const genres = movieClusters[i % movieClusters.length];
    const entry = b.addItem({
      kind: "movie",
      palette: "en",
      genres,
      lang: "en",
      date: isoDateDaysAgo(now, 400 + i * 90),
      voteAvg: 7.7 + (i % 4) * 0.25,
      voteCount: 600 + i * 40,
      pop: 35 + (i % 5) * 6,
    });
    watchedMovies.push(entry);
    // Movie #0 is rewatched (timesWatched: 3, overallTimeWatched: 3 * duration -> again: true)
    const duration = 7200000;
    const isRewatched = i === 0;
    library.push({
      _id: entry.tt,
      type: "movie",
      name: entry.rec.title,
      state: {
        lastWatched: isoTsDaysAgo(now, 4 + i * 14),
        timesWatched: isRewatched ? 3 : 1,
        duration,
        overallTimeWatched: isRewatched ? 3 * duration : duration,
      },
    });
  }

  const seriesClusters = [
    [18, 10765], [18, 80], [18, 9648], [10765, 9648],
  ];
  for (let i = 0; i < 6; i++) {
    const genres = seriesClusters[i % seriesClusters.length];
    const entry = b.addItem({
      kind: "tv",
      palette: "en",
      genres,
      lang: "en",
      date: isoDateDaysAgo(now, 360 + i * 110),
      voteAvg: 8.0 + (i % 3) * 0.2,
      voteCount: 420 + i * 35,
      pop: 40 + i * 4,
    });
    watchedSeries.push(entry);
    library.push({
      _id: entry.tt,
      type: "series",
      name: entry.rec.name,
      state: { lastWatched: isoTsDaysAgo(now, 10 + i * 25), timesWatched: 8, duration: 3000000, overallTimeWatched: 24000000 },
    });
  }

  // 3 dropped (<10% watched, >2d old)
  const droppedMovies = [];
  for (let i = 0; i < 3; i++) {
    const entry = b.addItem({
      kind: "movie",
      palette: "en",
      genres: [35],
      lang: "en",
      date: isoDateDaysAgo(now, 300 + i * 40),
      voteAvg: 6.1,
      voteCount: 250,
      pop: 25,
    });
    droppedMovies.push(entry);
    library.push({
      _id: entry.tt,
      type: "movie",
      name: entry.rec.title,
      state: { lastWatched: isoTsDaysAgo(now, 5 + i * 3), timesWatched: 0, duration: 7200000, overallTimeWatched: 300000 },
    });
  }

  // 4 watchlist items (saved, never watched)
  for (let i = 0; i < 4; i++) {
    const entry = b.addItem({
      kind: "movie",
      palette: "en",
      genres: [18, 53],
      lang: "en",
      date: isoDateDaysAgo(now, 250 + i * 30),
      voteAvg: 7.8,
      voteCount: 380,
      pop: 32,
    });
    library.push({
      _id: entry.tt,
      type: "movie",
      name: entry.rec.title,
      _ctime: isoTsDaysAgo(now, 4 + i * 5),
      state: {},
    });
  }

  // Intentional 3-film franchise cluster to test maxSameStem & franchise-stem spacing
  const franchiseCluster = [
    b.addItem({ kind: "movie", title: "Iron Bastion", allowSharedStem: true, genres: [18, 878], lang: "en", date: isoDateDaysAgo(now, 320), voteAvg: 8.3, voteCount: 950, pop: 68 }),
    b.addItem({ kind: "movie", title: "Iron Bastion: Reckoning", allowSharedStem: true, genres: [18, 878], lang: "en", date: isoDateDaysAgo(now, 260), voteAvg: 8.2, voteCount: 900, pop: 64 }),
    b.addItem({ kind: "movie", title: "Iron Bastion 3", allowSharedStem: true, genres: [18, 878], lang: "en", date: isoDateDaysAgo(now, 210), voteAvg: 8.1, voteCount: 860, pop: 60 }),
  ];

  // Seeded acclaimed hidden-gem candidates (voteAvg: 8.1, voteCount: 320, pop: 12)
  const gemMovies = Array.from({ length: 4 }, (_, i) => b.addItem({
    kind: "movie",
    palette: "en",
    genres: movieClusters[i % movieClusters.length],
    lang: "en",
    date: isoDateDaysAgo(now, 230 + i * 35),
    voteAvg: 8.1,
    voteCount: 320,
    pop: 12,
  }));

  // Obscure-junk trap (pop: 2, voteCount: 12, voteAvg: 8.5 -> must NOT leak into top-20)
  const obscureJunkTrap = b.addItem({
    kind: "movie",
    palette: "en",
    genres: [18, 878],
    lang: "en",
    date: isoDateDaysAgo(now, 280),
    voteAvg: 8.5,
    voteCount: 12,
    pop: 2,
  });

  // Unseen consensus + single-seed movie candidates (including franchise cluster + hidden gems)
  const regularCandMovies = Array.from({ length: 29 }, (_, i) => b.addItem({
    kind: "movie",
    palette: "en",
    genres: movieClusters[i % movieClusters.length],
    lang: "en",
    date: isoDateDaysAgo(now, 220 + i * 18),
    voteAvg: 7.6 + (i % 5) * 0.25,
    voteCount: 320 + i * 45,
    pop: 26 + (i % 8) * 5,
  }));
  const candMovies = [...franchiseCluster, ...gemMovies, ...regularCandMovies];

  const candSeries = Array.from({ length: 24 }, (_, i) => b.addItem({
    kind: "tv",
    palette: "en",
    genres: seriesClusters[i % seriesClusters.length],
    lang: "en",
    date: isoDateDaysAgo(now, 210 + i * 20),
    voteAvg: 7.8 + (i % 4) * 0.2,
    voteCount: 260 + i * 30,
    pop: 30 + (i % 6) * 5,
  }));
  const offTasteDistractor = b.addItem({
    kind: "movie",
    palette: "en",
    genres: [35, 27],
    lang: "en",
    date: isoDateDaysAgo(now, 300),
    voteAvg: 5.9,
    voteCount: 220,
    pop: 18,
  });

  // Wire overlapping recommendations so peer seeds mutually recommend watched peers + consensus unseen picks
  watchedMovies.forEach((m, idx) => {
    const peerA = watchedMovies[(idx + 1) % watchedMovies.length];
    const peerB = watchedMovies[(idx + 2) % watchedMovies.length];
    const c1 = candMovies[idx % 7]; // includes the 3 Iron Bastion films + 4 hidden gems
    const c2 = candMovies[(idx + 3) % 14];
    const c3 = candMovies[14 + (idx % 22)];
    const tail = idx === 17 ? [obscureJunkTrap] : [];
    b.setRecs("movie", m.id, [offTasteDistractor, c1, peerA, c2, peerB, c3, candMovies[(idx + 7) % candMovies.length], ...tail]);
  });
  watchedSeries.forEach((s, idx) => {
    const peerA = watchedSeries[(idx + 1) % watchedSeries.length];
    const peerB = watchedSeries[(idx + 2) % watchedSeries.length];
    b.setRecs("tv", s.id, [candSeries[idx % 4], peerA, candSeries[(idx + 2) % 8], peerB, candSeries[8 + (idx % 16)]]);
  });
  droppedMovies.forEach((d) => b.setRecs("movie", d.id, [offTasteDistractor, obscureJunkTrap]));

  // Discover pools (fresh window + older acclaimed gems + old/unreleased/adult/obscure guard items)
  for (let i = 0; i < 14; i++) {
    const entry = b.addItem({
      kind: "movie",
      palette: "en",
      genres: movieClusters[i % movieClusters.length],
      lang: "en",
      date: isoDateDaysAgo(now, 15 + i * 7),
      voteAvg: 7.6 + (i % 4) * 0.25,
      voteCount: 140 + i * 30,
      pop: 55 + (14 - i) * 4,
    });
    b.discover.movie.push(entry.rec);
  }
  for (const gem of gemMovies) b.discover.movie.push(gem.rec);
  b.discover.movie.push(obscureJunkTrap.rec);

  for (let i = 0; i < 10; i++) {
    const entry = b.addItem({
      kind: "tv",
      palette: "en",
      genres: seriesClusters[i % seriesClusters.length],
      lang: "en",
      date: isoDateDaysAgo(now, 12 + i * 9),
      voteAvg: 7.7 + (i % 4) * 0.2,
      voteCount: 55 + i * 20,
      pop: 50 + (10 - i) * 3,
    });
    b.discover.tv.push(entry.rec);
  }
  b.discover.movie.push(
    b.addItem({ kind: "movie", palette: "en", genres: [18, 53], lang: "en", date: isoDateDaysAgo(now, 220), voteAvg: 8.5, voteCount: 800, pop: 120 }).rec,
    b.addItem({ kind: "movie", palette: "en", genres: [18, 878], lang: "en", date: isoDateDaysAgo(now, -45), voteAvg: 8.2, voteCount: 90, pop: 110 }).rec,
    b.addItem({ kind: "movie", palette: "en", genres: [18], lang: "en", date: isoDateDaysAgo(now, 20), voteAvg: 8.0, voteCount: 150, pop: 130, adult: true }).rec,
  );
  b.discover.tv.push(
    b.addItem({ kind: "tv", palette: "en", genres: [18, 10765], lang: "en", date: isoDateDaysAgo(now, 200), voteAvg: 8.4, voteCount: 600, pop: 95 }).rec,
    b.addItem({ kind: "tv", palette: "en", genres: [18, 10765], lang: "en", date: isoDateDaysAgo(now, -30), voteAvg: 8.0, voteCount: 50, pop: 90 }).rec,
  );

  return {
    id: "en-cinephile",
    now,
    targetLang: null,
    library,
    skipIds: [],
    hiddenNames: [],
    tmdb: { find: b.find, externalIds: b.externalIds, recs: b.recs, discover: b.discover },
  };
}

function buildJaAnimeFan(now) {
  const b = createFixtureBuilder(now);
  const library = [];
  const jaSeries = [];
  const jaMovies = [];

  for (let i = 0; i < 14; i++) {
    const genres = i % 2 === 0 ? [16, 10765] : [16, 10759];
    const entry = b.addItem({
      kind: "tv",
      palette: "ja",
      genres,
      lang: "ja",
      date: isoDateDaysAgo(now, 300 + i * 75),
      voteAvg: 8.1 + (i % 4) * 0.2,
      voteCount: 380 + i * 35,
      pop: 42 + i * 3,
    });
    jaSeries.push(entry);
    library.push({
      _id: entry.tt,
      type: "series",
      name: entry.rec.name,
      state: { lastWatched: isoTsDaysAgo(now, 3 + i * 12), timesWatched: 12, duration: 1440000, overallTimeWatched: 17280000 },
    });
  }

  for (let i = 0; i < 6; i++) {
    const genres = i % 2 === 0 ? [16, 14] : [16, 12];
    const entry = b.addItem({
      kind: "movie",
      palette: "ja",
      genres,
      lang: "ja",
      date: isoDateDaysAgo(now, 350 + i * 100),
      voteAvg: 8.0 + (i % 3) * 0.25,
      voteCount: 500 + i * 40,
      pop: 45 + i * 4,
    });
    jaMovies.push(entry);
    library.push({
      _id: entry.tt,
      type: "movie",
      name: entry.rec.title,
      state: { lastWatched: isoTsDaysAgo(now, 6 + i * 18), timesWatched: 1, duration: 6000000, overallTimeWatched: 6000000 },
    });
  }

  // 2 English fantasy films (keeps ja share > 0.75: 20/22 = 90.9%)
  const enMovies = [];
  for (let i = 0; i < 2; i++) {
    const entry = b.addItem({
      kind: "movie",
      palette: "en",
      genres: [14, 12],
      lang: "en",
      date: isoDateDaysAgo(now, 420 + i * 80),
      voteAvg: 7.5,
      voteCount: 400,
      pop: 35,
    });
    enMovies.push(entry);
    library.push({
      _id: entry.tt,
      type: "movie",
      name: entry.rec.title,
      state: { lastWatched: isoTsDaysAgo(now, 45 + i * 30), timesWatched: 1, duration: 6000000, overallTimeWatched: 6000000 },
    });
  }

  const candSeries = Array.from({ length: 28 }, (_, i) => b.addItem({
    kind: "tv",
    palette: "ja",
    genres: i % 2 === 0 ? [16, 10765] : [16, 10759],
    lang: "ja",
    date: isoDateDaysAgo(now, 240 + i * 22),
    voteAvg: 7.9 + (i % 4) * 0.2,
    voteCount: 300 + i * 25,
    pop: 18 + (i % 6) * 6,
  }));
  const candMovies = Array.from({ length: 24 }, (_, i) => b.addItem({
    kind: "movie",
    palette: "ja",
    genres: i % 2 === 0 ? [16, 14] : [16, 12],
    lang: "ja",
    date: isoDateDaysAgo(now, 260 + i * 25),
    voteAvg: 7.8 + (i % 4) * 0.2,
    voteCount: 340 + i * 30,
    pop: 16 + (i % 6) * 5,
  }));

  jaSeries.forEach((s, idx) => {
    const peerA = jaSeries[(idx + 1) % jaSeries.length];
    const peerB = jaSeries[(idx + 2) % jaSeries.length];
    b.setRecs("tv", s.id, [candSeries[idx % 5], peerA, candSeries[(idx + 3) % 10], peerB, candSeries[10 + (idx % 18)]]);
  });
  jaMovies.forEach((m, idx) => {
    const peerA = jaMovies[(idx + 1) % jaMovies.length];
    b.setRecs("movie", m.id, [candMovies[idx % 4], peerA, candMovies[4 + (idx % 10)], candMovies[14 + (idx % 10)]]);
  });
  enMovies.forEach((m, idx) => {
    b.setRecs("movie", m.id, [candMovies[18 + idx], candMovies[19 + idx]]);
  });

  // Discover: 22 popular English titles that crowd out Japanese releases on pure popularity.desc,
  // plus fresh seasonal Japanese anime TV with low vote_count (4..8) and fresh Japanese films.
  for (let i = 0; i < 22; i++) {
    b.discover.tv.push(b.addItem({
      kind: "tv",
      palette: "en",
      genres: [16, 10765, 10759],
      lang: "en",
      date: isoDateDaysAgo(now, 10 + i * 4),
      voteAvg: 7.5 + (i % 3) * 0.2,
      voteCount: 400 + i * 35,
      pop: 110 + (22 - i) * 5,
    }).rec);
  }
  for (let i = 0; i < 8; i++) {
    b.discover.tv.push(b.addItem({
      kind: "tv",
      palette: "ja",
      genres: [16, 10765],
      lang: "ja",
      date: isoDateDaysAgo(now, 8 + i * 7),
      voteAvg: 8.1 + (i % 4) * 0.15,
      voteCount: 4 + (i % 5),
      pop: 34 + (8 - i) * 3,
    }).rec);
  }
  for (let i = 0; i < 6; i++) {
    b.discover.tv.push(b.addItem({
      kind: "tv",
      palette: "ja",
      genres: [16, 10759],
      lang: "ja",
      date: isoDateDaysAgo(now, 25 + i * 12),
      voteAvg: 8.0 + (i % 3) * 0.2,
      voteCount: 18 + i * 6,
      pop: 28 + (6 - i) * 2,
    }).rec);
  }

  for (let i = 0; i < 20; i++) {
    b.discover.movie.push(b.addItem({
      kind: "movie",
      palette: "en",
      genres: [16, 14, 12],
      lang: "en",
      date: isoDateDaysAgo(now, 14 + i * 5),
      voteAvg: 7.4 + (i % 4) * 0.15,
      voteCount: 450 + i * 40,
      pop: 100 + (20 - i) * 4,
    }).rec);
  }
  for (let i = 0; i < 6; i++) {
    b.discover.movie.push(b.addItem({
      kind: "movie",
      palette: "ja",
      genres: [16, 14],
      lang: "ja",
      date: isoDateDaysAgo(now, 18 + i * 11),
      voteAvg: 8.2 + (i % 3) * 0.2,
      voteCount: 25 + i * 14,
      pop: 30 + (6 - i) * 3,
    }).rec);
  }

  return {
    id: "ja-anime-fan",
    now,
    targetLang: "ja",
    library,
    skipIds: [],
    hiddenNames: [],
    tmdb: { find: b.find, externalIds: b.externalIds, recs: b.recs, discover: b.discover },
  };
}

function buildKoDramaFan(now) {
  const b = createFixtureBuilder(now);
  const library = [];
  const koSeries = [];
  const koMovies = [];
  const enMovies = [];

  for (let i = 0; i < 8; i++) {
    const genres = i % 2 === 0 ? [18, 80, 9648] : [18, 9648];
    const entry = b.addItem({
      kind: "tv",
      palette: "ko",
      genres,
      lang: "ko",
      date: isoDateDaysAgo(now, 320 + i * 80),
      voteAvg: 8.1 + (i % 3) * 0.2,
      voteCount: 260 + i * 30,
      pop: 40 + i * 4,
    });
    koSeries.push(entry);
    library.push({
      _id: entry.tt,
      type: "series",
      name: entry.rec.name,
      state: { lastWatched: isoTsDaysAgo(now, 4 + i * 14), timesWatched: 10, duration: 3600000, overallTimeWatched: 36000000 },
    });
  }

  for (let i = 0; i < 4; i++) {
    const genres = [18, 53, 80];
    const entry = b.addItem({
      kind: "movie",
      palette: "ko",
      genres,
      lang: "ko",
      date: isoDateDaysAgo(now, 380 + i * 95),
      voteAvg: 8.0 + (i % 3) * 0.2,
      voteCount: 410 + i * 40,
      pop: 38 + i * 3,
    });
    koMovies.push(entry);
    library.push({
      _id: entry.tt,
      type: "movie",
      name: entry.rec.title,
      state: { lastWatched: isoTsDaysAgo(now, 8 + i * 20), timesWatched: 1, duration: 7200000, overallTimeWatched: 7200000 },
    });
  }

  // 6 English drama/thriller films -> ko share = 12/18 = 0.667 (~0.65)
  for (let i = 0; i < 6; i++) {
    const genres = [18, 53];
    const entry = b.addItem({
      kind: "movie",
      palette: "en",
      genres,
      lang: "en",
      date: isoDateDaysAgo(now, 450 + i * 70),
      voteAvg: 7.5 + (i % 3) * 0.2,
      voteCount: 380 + i * 30,
      pop: 32 + i * 2,
    });
    enMovies.push(entry);
    library.push({
      _id: entry.tt,
      type: "movie",
      name: entry.rec.title,
      state: { lastWatched: isoTsDaysAgo(now, 20 + i * 22), timesWatched: 1, duration: 7200000, overallTimeWatched: 7200000 },
    });
  }

  const candSeries = Array.from({ length: 24 }, (_, i) => b.addItem({
    kind: "tv",
    palette: "ko",
    genres: i % 2 === 0 ? [18, 80, 9648] : [18, 9648],
    lang: "ko",
    date: isoDateDaysAgo(now, 250 + i * 24),
    voteAvg: 7.9 + (i % 4) * 0.2,
    voteCount: 200 + i * 20,
    pop: 18 + (i % 6) * 5,
  }));
  const candMovies = Array.from({ length: 24 }, (_, i) => b.addItem({
    kind: "movie",
    palette: i % 4 === 3 ? "en" : "ko",
    genres: [18, 53, 80],
    lang: i % 4 === 3 ? "en" : "ko",
    date: isoDateDaysAgo(now, 260 + i * 22),
    voteAvg: 7.8 + (i % 4) * 0.2,
    voteCount: 280 + i * 25,
    pop: 20 + (i % 6) * 4,
  }));

  koSeries.forEach((s, idx) => {
    const peerA = koSeries[(idx + 1) % koSeries.length];
    const peerB = koSeries[(idx + 2) % koSeries.length];
    b.setRecs("tv", s.id, [candSeries[idx % 4], peerA, candSeries[(idx + 2) % 8], peerB, candSeries[8 + (idx % 16)]]);
  });
  koMovies.forEach((m, idx) => {
    const peerA = koMovies[(idx + 1) % koMovies.length];
    b.setRecs("movie", m.id, [candMovies[idx % 3], peerA, candMovies[3 + (idx % 9)], candMovies[12 + (idx % 12)]]);
  });
  enMovies.forEach((m, idx) => {
    const peerA = enMovies[(idx + 1) % enMovies.length];
    b.setRecs("movie", m.id, [candMovies[6 + (idx % 6)], peerA, candMovies[15 + (idx % 8)]]);
  });

  // Popular English discover items crowding out Korean low/moderate-vote fresh releases
  for (let i = 0; i < 22; i++) {
    b.discover.tv.push(b.addItem({
      kind: "tv",
      palette: "en",
      genres: [18, 80, 9648],
      lang: "en",
      date: isoDateDaysAgo(now, 12 + i * 5),
      voteAvg: 7.4 + (i % 3) * 0.2,
      voteCount: 340 + i * 30,
      pop: 105 + (22 - i) * 4,
    }).rec);
  }
  for (let i = 0; i < 8; i++) {
    b.discover.tv.push(b.addItem({
      kind: "tv",
      palette: "ko",
      genres: [18, 80, 9648],
      lang: "ko",
      date: isoDateDaysAgo(now, 10 + i * 8),
      voteAvg: 8.1 + (i % 3) * 0.2,
      voteCount: 4 + (i % 5),
      pop: 32 + (8 - i) * 3,
    }).rec);
  }
  for (let i = 0; i < 4; i++) {
    b.discover.tv.push(b.addItem({
      kind: "tv",
      palette: "ko",
      genres: [18, 9648],
      lang: "ko",
      date: isoDateDaysAgo(now, 30 + i * 14),
      voteAvg: 8.0,
      voteCount: 16 + i * 7,
      pop: 26 + (4 - i) * 2,
    }).rec);
  }

  for (let i = 0; i < 20; i++) {
    b.discover.movie.push(b.addItem({
      kind: "movie",
      palette: "en",
      genres: [18, 53, 80],
      lang: "en",
      date: isoDateDaysAgo(now, 14 + i * 5),
      voteAvg: 7.3 + (i % 4) * 0.15,
      voteCount: 380 + i * 35,
      pop: 100 + (20 - i) * 4,
    }).rec);
  }
  for (let i = 0; i < 5; i++) {
    b.discover.movie.push(b.addItem({
      kind: "movie",
      palette: "ko",
      genres: [18, 53, 80],
      lang: "ko",
      date: isoDateDaysAgo(now, 16 + i * 12),
      voteAvg: 8.1 + (i % 3) * 0.2,
      voteCount: 24 + i * 12,
      pop: 28 + (5 - i) * 3,
    }).rec);
  }

  return {
    id: "ko-drama-fan",
    now,
    targetLang: "ko",
    library,
    skipIds: [],
    hiddenNames: [],
    tmdb: { find: b.find, externalIds: b.externalIds, recs: b.recs, discover: b.discover },
  };
}

function buildMixedViewer(now) {
  const b = createFixtureBuilder(now);
  const library = [];
  const movies = [];
  const series = [];

  // 10 en movies + 3 es movies = 13 movies; 10 en series + 3 es series = 13 series
  // es share = 6/26 = 23.1% (~0.22), spread across recency
  for (let i = 0; i < 13; i++) {
    const isEs = i === 1 || i === 5 || i === 9;
    const genres = i % 2 === 0 ? [18, 53] : [35, 18];
    const entry = b.addItem({
      kind: "movie",
      palette: isEs ? "es" : "en",
      genres,
      lang: isEs ? "es" : "en",
      date: isoDateDaysAgo(now, 320 + i * 65),
      voteAvg: 7.7 + (i % 4) * 0.2,
      voteCount: 350 + i * 30,
      pop: 34 + (i % 5) * 4,
    });
    movies.push(entry);
    library.push({
      _id: entry.tt,
      type: "movie",
      name: entry.rec.title,
      state: { lastWatched: isoTsDaysAgo(now, 5 + i * 15), timesWatched: 1, duration: 6600000, overallTimeWatched: 6600000 },
    });
  }

  for (let i = 0; i < 13; i++) {
    const isEs = i === 1 || i === 5 || i === 9;
    const genres = i % 2 === 0 ? [18, 80] : [10765, 18];
    const entry = b.addItem({
      kind: "tv",
      palette: isEs ? "es" : "en",
      genres,
      lang: isEs ? "es" : "en",
      date: isoDateDaysAgo(now, 310 + i * 60),
      voteAvg: 7.8 + (i % 4) * 0.2,
      voteCount: 300 + i * 25,
      pop: 36 + (i % 5) * 4,
    });
    series.push(entry);
    library.push({
      _id: entry.tt,
      type: "series",
      name: entry.rec.name,
      state: { lastWatched: isoTsDaysAgo(now, 4 + i * 13), timesWatched: 8, duration: 2800000, overallTimeWatched: 22400000 },
    });
  }

  // 1 early-abandoned dismissed title (~30% watched, dismissedAgoDays: 3)
  const dismissedAbandoned = b.addItem({
    kind: "movie",
    palette: "en",
    genres: [27, 53],
    lang: "en",
    date: isoDateDaysAgo(now, 260),
    voteAvg: 6.7,
    voteCount: 280,
    pop: 29,
  });
  library.push({
    _id: dismissedAbandoned.tt,
    type: "movie",
    name: dismissedAbandoned.rec.title,
    state: { lastWatched: isoTsDaysAgo(now, 3), timesWatched: 0, duration: 7200000, overallTimeWatched: 2160000 },
  });

  // 1 watched tmdb:<id> library entry (verifies tmdb: leak prevention in watchedLeak)
  const tmdbWatchedMovie = b.addItem({
    kind: "movie",
    palette: "en",
    genres: [18, 53],
    lang: "en",
    date: isoDateDaysAgo(now, 270),
    voteAvg: 8.3,
    voteCount: 580,
    pop: 52,
  });
  library.push({
    _id: `tmdb:${tmdbWatchedMovie.id}`,
    type: "movie",
    name: tmdbWatchedMovie.rec.title,
    state: { lastWatched: isoTsDaysAgo(now, 12), timesWatched: 1, duration: 6600000, overallTimeWatched: 6600000 },
  });

  const hiddenMovie = b.addItem({ kind: "movie", palette: "en", genres: [18, 53], lang: "en", date: isoDateDaysAgo(now, 240), voteAvg: 8.6, voteCount: 900, pop: 95 });
  const hiddenSeries = b.addItem({ kind: "tv", palette: "en", genres: [18, 80], lang: "en", date: isoDateDaysAgo(now, 210), voteAvg: 8.7, voteCount: 850, pop: 92 });
  const unreleasedMovie = b.addItem({ kind: "movie", palette: "en", genres: [18, 53], lang: "en", date: isoDateDaysAgo(now, -90), voteAvg: 8.8, voteCount: 200, pop: 120 });
  const adultMovie = b.addItem({ kind: "movie", palette: "en", genres: [18, 53], lang: "en", date: isoDateDaysAgo(now, 25), voteAvg: 8.5, voteCount: 250, pop: 110, adult: true });

  const candMovies = Array.from({ length: 28 }, (_, i) => b.addItem({
    kind: "movie",
    palette: i % 5 === 0 ? "es" : "en",
    genres: i % 2 === 0 ? [18, 53] : [35, 18],
    lang: i % 5 === 0 ? "es" : "en",
    date: isoDateDaysAgo(now, 240 + i * 20),
    voteAvg: 7.7 + (i % 4) * 0.2,
    voteCount: 320 + i * 30,
    pop: 20 + (i % 6) * 5,
  }));
  const candSeries = Array.from({ length: 28 }, (_, i) => b.addItem({
    kind: "tv",
    palette: i % 5 === 0 ? "es" : "en",
    genres: i % 2 === 0 ? [18, 80] : [10765, 18],
    lang: i % 5 === 0 ? "es" : "en",
    date: isoDateDaysAgo(now, 230 + i * 20),
    voteAvg: 7.8 + (i % 4) * 0.2,
    voteCount: 290 + i * 25,
    pop: 22 + (i % 6) * 5,
  }));

  movies.forEach((m, idx) => {
    const peerA = movies[(idx + 1) % movies.length];
    const peerB = movies[(idx + 2) % movies.length];
    const extra = idx === 0 ? [hiddenMovie, unreleasedMovie, adultMovie] : [];
    b.setRecs("movie", m.id, [...extra, candMovies[idx % 4], peerA, candMovies[4 + (idx % 8)], peerB, candMovies[12 + (idx % 16)]]);
  });
  b.setRecs("movie", dismissedAbandoned.id, [candMovies[20], candMovies[21], candMovies[22]]);
  series.forEach((s, idx) => {
    const peerA = series[(idx + 1) % series.length];
    const peerB = series[(idx + 2) % series.length];
    const extra = idx === 0 ? [hiddenSeries] : [];
    b.setRecs("tv", s.id, [...extra, candSeries[idx % 4], peerA, candSeries[4 + (idx % 8)], peerB, candSeries[12 + (idx % 16)]]);
  });

  // Discover pools with both en and es fresh items + hygiene traps + older tmdbWatchedMovie
  for (let i = 0; i < 16; i++) {
    b.discover.movie.push(b.addItem({
      kind: "movie",
      palette: "en",
      genres: i % 2 === 0 ? [18, 53] : [35, 18],
      lang: "en",
      date: isoDateDaysAgo(now, 15 + i * 7),
      voteAvg: 7.4 + (i % 4) * 0.15,
      voteCount: 300 + i * 35,
      pop: 95 + (16 - i) * 4,
    }).rec);
  }
  for (let i = 0; i < 6; i++) {
    b.discover.movie.push(b.addItem({
      kind: "movie",
      palette: "es",
      genres: [18, 53],
      lang: "es",
      date: isoDateDaysAgo(now, 18 + i * 12),
      voteAvg: 7.9 + (i % 3) * 0.2,
      voteCount: 25 + i * 10,
      pop: 28 + (6 - i) * 3,
    }).rec);
  }
  b.discover.movie.push(hiddenMovie.rec, unreleasedMovie.rec, adultMovie.rec, tmdbWatchedMovie.rec);

  for (let i = 0; i < 16; i++) {
    b.discover.tv.push(b.addItem({
      kind: "tv",
      palette: "en",
      genres: i % 2 === 0 ? [18, 80] : [10765, 18],
      lang: "en",
      date: isoDateDaysAgo(now, 12 + i * 7),
      voteAvg: 7.5 + (i % 4) * 0.15,
      voteCount: 260 + i * 25,
      pop: 90 + (16 - i) * 4,
    }).rec);
  }
  for (let i = 0; i < 6; i++) {
    b.discover.tv.push(b.addItem({
      kind: "tv",
      palette: "es",
      genres: [18, 80],
      lang: "es",
      date: isoDateDaysAgo(now, 14 + i * 11),
      voteAvg: 8.0 + (i % 3) * 0.2,
      voteCount: 5 + i * 3,
      pop: 26 + (6 - i) * 3,
    }).rec);
  }
  b.discover.tv.push(hiddenSeries.rec);

  const signals = {
    [candMovies[0].tt]: { type: "movie", name: candMovies[0].rec.title, seen: 5, opens: 0, dwellMs: 0, seenAgoDays: 1 },
    [candMovies[1].tt]: { type: "movie", name: candMovies[1].rec.title, seen: 2, opens: 1, dwellMs: 1200, openAgoDays: 1 },
    [candMovies[2].tt]: { type: "movie", name: candMovies[2].rec.title, seen: 1, opens: 1, dwellMs: 12000, openAgoDays: 1 },
    [candSeries[0].tt]: { type: "series", name: candSeries[0].rec.name, seen: 5, opens: 0, dwellMs: 0, seenAgoDays: 2 },
    [candSeries[1].tt]: { type: "series", name: candSeries[1].rec.name, seen: 1, opens: 1, dwellMs: 11000, openAgoDays: 1 },
    [dismissedAbandoned.tt]: { type: "movie", name: dismissedAbandoned.rec.title, seen: 0, opens: 0, dwellMs: 0, dismissedAgoDays: 3 },
  };

  // Pre-seed store.searchImdb so signalAdjFor() exercises searchImdb lookup on clean-cache runs
  const searchImdb = {
    [`movie:${candMovies[0].id}`]: candMovies[0].tt,
    [`movie:${candMovies[1].id}`]: candMovies[1].tt,
    [`movie:${candMovies[2].id}`]: candMovies[2].tt,
    [`tv:${candSeries[0].id}`]: candSeries[0].tt,
    [`tv:${candSeries[1].id}`]: candSeries[1].tt,
    [`movie:${dismissedAbandoned.id}`]: dismissedAbandoned.tt,
  };

  return {
    id: "mixed-viewer",
    now,
    targetLang: "es",
    library,
    skipIds: [hiddenMovie.tt, hiddenSeries.tt],
    hiddenNames: [hiddenMovie.rec.title, hiddenSeries.rec.name],
    signals,
    store: { searchImdb },
    tmdb: { find: b.find, externalIds: b.externalIds, recs: b.recs, discover: b.discover },
  };
}

// ---- 4 New Realistic Profiles for REV 135 & REV 136 ----

function buildDramaPlusDistinct(now) {
  const b = createFixtureBuilder(now);
  const library = [];
  const watched = [];

  // 20 watched movies: 14/20 (70%) carry Drama (18) alongside Sci-Fi (878), Animation (16), Mystery (9648) (~30-35% each)
  const genreSchedule = [
    [18, 878], [18, 16], [18, 9648], [18, 878], [18, 16],
    [18, 9648], [18, 878], [18, 16], [18, 9648], [18, 878],
    [18, 16], [18, 9648], [18, 878], [18, 16],
    [878], [16], [9648], [878], [16], [9648],
  ];

  for (let i = 0; i < genreSchedule.length; i++) {
    const entry = b.addItem({
      kind: "movie",
      palette: "en",
      genres: genreSchedule[i],
      lang: "en",
      date: isoDateDaysAgo(now, 320 + i * 60),
      voteAvg: 7.8 + (i % 4) * 0.2,
      voteCount: 520 + i * 35,
      pop: 34 + (i % 5) * 5,
    });
    watched.push(entry);
    library.push({
      _id: entry.tt,
      type: "movie",
      name: entry.rec.title,
      state: { lastWatched: isoTsDaysAgo(now, 4 + i * 11), timesWatched: 1, duration: 7200000, overallTimeWatched: 7200000 },
    });
  }

  // Popular pure-Drama [18] candidates (tempting without Genre IDF / calibration)
  const pureDramaCands = Array.from({ length: 16 }, (_, i) => b.addItem({
    kind: "movie",
    palette: "en",
    genres: [18],
    lang: "en",
    date: isoDateDaysAgo(now, 210 + i * 25),
    voteAvg: 8.0 + (i % 3) * 0.2,
    voteCount: 950 + i * 60,
    pop: 72 + (16 - i) * 3,
  }));

  // Distinctive Sci-Fi / Animation / Mystery candidates (mix of pure & pairs, including acclaimed gems)
  const distinctGenres = [
    [878], [16], [9648], [878, 9648], [16, 878], [16, 9648],
    [18, 878], [18, 16], [18, 9648], [878], [16], [9648],
  ];
  const distinctCands = Array.from({ length: 24 }, (_, i) => b.addItem({
    kind: "movie",
    palette: "en",
    genres: distinctGenres[i % distinctGenres.length],
    lang: "en",
    date: isoDateDaysAgo(now, 230 + i * 20),
    voteAvg: 7.9 + (i % 4) * 0.15,
    voteCount: 240 + (i % 6) * 80,
    pop: 14 + (i % 5) * 6,
  }));

  watched.forEach((m, idx) => {
    const peerA = watched[(idx + 1) % watched.length];
    const peerB = watched[(idx + 2) % watched.length];
    const d1 = pureDramaCands[idx % pureDramaCands.length];
    const d2 = pureDramaCands[(idx + 5) % pureDramaCands.length];
    const s1 = distinctCands[idx % distinctCands.length];
    const s2 = distinctCands[(idx + 7) % distinctCands.length];
    const s3 = distinctCands[(idx + 13) % distinctCands.length];
    b.setRecs("movie", m.id, [d1, s1, peerA, d2, s2, peerB, s3]);
  });

  // Discover pool: older pure-Drama + distinctive candidates (for AI discover) + fresh mix within 150d
  for (const c of pureDramaCands) b.discover.movie.push(c.rec);
  for (const c of distinctCands) b.discover.movie.push(c.rec);
  for (let i = 0; i < 10; i++) {
    b.discover.movie.push(b.addItem({
      kind: "movie",
      palette: "en",
      genres: i % 2 === 0 ? [18] : distinctGenres[i % 6],
      lang: "en",
      date: isoDateDaysAgo(now, 14 + i * 10),
      voteAvg: 7.7 + (i % 4) * 0.15,
      voteCount: 160 + i * 35,
      pop: i % 2 === 0 ? 78 - i * 2 : 42 - i * 2,
    }).rec);
  }

  return {
    id: "drama-plus-distinct",
    now,
    targetLang: null,
    momentumGenre: null,
    library,
    skipIds: [],
    hiddenNames: [],
    tmdb: { find: b.find, externalIds: b.externalIds, recs: b.recs, discover: b.discover },
  };
}

function addOlderEnDramaThrillerBase(b, now, library) {
  const olderMovies = [];
  const olderSeries = [];
  const movieGenres = [[18, 53], [18, 80], [53, 9648], [18, 53, 80]];
  const seriesGenres = [[18, 80], [18, 9648], [18, 80, 9648]];

  // 16 older English Drama/Thriller movies (60..285 days ago)
  for (let i = 0; i < 16; i++) {
    const entry = b.addItem({
      kind: "movie",
      palette: "en",
      genres: movieGenres[i % movieGenres.length],
      lang: "en",
      date: isoDateDaysAgo(now, 420 + i * 65),
      voteAvg: 7.7 + (i % 4) * 0.2,
      voteCount: 550 + i * 40,
      pop: 36 + (i % 5) * 5,
    });
    olderMovies.push(entry);
    library.push({
      _id: entry.tt,
      type: "movie",
      name: entry.rec.title,
      state: { lastWatched: isoTsDaysAgo(now, 60 + i * 15), timesWatched: 1, duration: 7200000, overallTimeWatched: 7200000 },
    });
  }

  // 8 older English Drama/Crime/Mystery series (65..275 days ago)
  for (let i = 0; i < 8; i++) {
    const entry = b.addItem({
      kind: "tv",
      palette: "en",
      genres: seriesGenres[i % seriesGenres.length],
      lang: "en",
      date: isoDateDaysAgo(now, 400 + i * 75),
      voteAvg: 7.9 + (i % 3) * 0.2,
      voteCount: 380 + i * 35,
      pop: 38 + (i % 4) * 4,
    });
    olderSeries.push(entry);
    library.push({
      _id: entry.tt,
      type: "series",
      name: entry.rec.name,
      state: { lastWatched: isoTsDaysAgo(now, 65 + i * 30), timesWatched: 8, duration: 3000000, overallTimeWatched: 24000000 },
    });
  }

  const candEnMovies = Array.from({ length: 34 }, (_, i) => b.addItem({
    kind: "movie",
    palette: "en",
    genres: movieGenres[i % movieGenres.length],
    lang: "en",
    date: isoDateDaysAgo(now, 240 + i * 18),
    voteAvg: i < 12 ? (7.9 + (i % 4) * 0.15) : (7.7 + (i % 4) * 0.2),
    voteCount: 360 + i * 30,
    pop: i < 12 ? (34 + (i % 5) * 4) : (18 + (i % 6) * 5),
  }));
  const candEnSeries = Array.from({ length: 22 }, (_, i) => b.addItem({
    kind: "tv",
    palette: "en",
    genres: seriesGenres[i % seriesGenres.length],
    lang: "en",
    date: isoDateDaysAgo(now, 230 + i * 20),
    voteAvg: i < 8 ? (8.0 + (i % 3) * 0.15) : (7.8 + (i % 4) * 0.2),
    voteCount: 280 + i * 25,
    pop: i < 8 ? (36 + (i % 4) * 4) : (20 + (i % 5) * 5),
  }));

  olderMovies.forEach((m, idx) => {
    const peerA = olderMovies[(idx + 1) % olderMovies.length];
    const peerB = olderMovies[(idx + 2) % olderMovies.length];
    b.setRecs("movie", m.id, [
      candEnMovies[idx % 14],
      peerA,
      candEnMovies[(idx + 5) % 14],
      peerB,
      candEnMovies[14 + (idx % 20)],
    ]);
  });
  olderSeries.forEach((s, idx) => {
    const peerA = olderSeries[(idx + 1) % olderSeries.length];
    const peerB = olderSeries[(idx + 2) % olderSeries.length];
    b.setRecs("tv", s.id, [
      candEnSeries[idx % 8],
      peerA,
      candEnSeries[(idx + 3) % 8],
      peerB,
      candEnSeries[8 + (idx % 14)],
    ]);
  });

  for (let i = 0; i < 10; i++) {
    b.discover.movie.push(b.addItem({
      kind: "movie",
      palette: "en",
      genres: movieGenres[i % movieGenres.length],
      lang: "en",
      date: isoDateDaysAgo(now, 15 + i * 10),
      voteAvg: 7.5 + (i % 4) * 0.2,
      voteCount: 240 + i * 35,
      pop: 65 + (10 - i) * 3,
    }).rec);
  }
  for (let i = 0; i < 8; i++) {
    b.discover.tv.push(b.addItem({
      kind: "tv",
      palette: "en",
      genres: seriesGenres[i % seriesGenres.length],
      lang: "en",
      date: isoDateDaysAgo(now, 14 + i * 12),
      voteAvg: 7.6 + (i % 4) * 0.2,
      voteCount: 140 + i * 25,
      pop: 60 + (8 - i) * 3,
    }).rec);
  }

  return { olderMovies, olderSeries, candEnMovies, candEnSeries };
}

function buildBingeShift(now) {
  const b = createFixtureBuilder(now);
  const library = [];
  addOlderEnDramaThrillerBase(b, now, library);

  // 4 recent Japanese Animation/Sci-Fi watches (1..8 days ago)
  const recentJaSeries = [];
  for (let i = 0; i < 2; i++) {
    const entry = b.addItem({
      kind: "tv",
      palette: "ja",
      genres: [16, 10765],
      lang: "ja",
      date: isoDateDaysAgo(now, 260 + i * 90),
      voteAvg: 8.3 + i * 0.1,
      voteCount: 420 + i * 50,
      pop: 48 + i * 4,
    });
    recentJaSeries.push(entry);
    library.push({
      _id: entry.tt,
      type: "series",
      name: entry.rec.name,
      state: { lastWatched: isoTsDaysAgo(now, 1 + i * 4), timesWatched: 12, duration: 1440000, overallTimeWatched: 17280000 },
    });
  }

  const recentJaMovies = [];
  for (let i = 0; i < 2; i++) {
    const entry = b.addItem({
      kind: "movie",
      palette: "ja",
      genres: [16, 878],
      lang: "ja",
      date: isoDateDaysAgo(now, 290 + i * 80),
      voteAvg: 8.2 + i * 0.15,
      voteCount: 480 + i * 60,
      pop: 46 + i * 4,
    });
    recentJaMovies.push(entry);
    library.push({
      _id: entry.tt,
      type: "movie",
      name: entry.rec.title,
      state: { lastWatched: isoTsDaysAgo(now, 3 + i * 4), timesWatched: 1, duration: 6000000, overallTimeWatched: 6000000 },
    });
  }

  const candJaSeries = Array.from({ length: 14 }, (_, i) => b.addItem({
    kind: "tv",
    palette: "ja",
    genres: [16, 10765],
    lang: "ja",
    date: isoDateDaysAgo(now, 220 + i * 24),
    voteAvg: 8.0 + (i % 4) * 0.15,
    voteCount: 280 + i * 30,
    pop: 18 + (i % 5) * 6,
  }));
  const candJaMovies = Array.from({ length: 14 }, (_, i) => b.addItem({
    kind: "movie",
    palette: "ja",
    genres: [16, 878],
    lang: "ja",
    date: isoDateDaysAgo(now, 220 + i * 24),
    voteAvg: 8.0 + (i % 4) * 0.15,
    voteCount: 300 + i * 35,
    pop: 16 + (i % 5) * 6,
  }));

  recentJaSeries.forEach((s, idx) => {
    const peer = recentJaSeries[(idx + 1) % recentJaSeries.length];
    b.setRecs("tv", s.id, [
      candJaSeries[idx * 2],
      peer,
      candJaSeries[idx * 2 + 1],
      candJaSeries[4 + idx * 3],
      candJaSeries[5 + idx * 3],
      candJaSeries[10 + idx],
    ]);
  });
  recentJaMovies.forEach((m, idx) => {
    const peer = recentJaMovies[(idx + 1) % recentJaMovies.length];
    b.setRecs("movie", m.id, [
      candJaMovies[idx * 2],
      peer,
      candJaMovies[idx * 2 + 1],
      candJaMovies[4 + idx * 3],
      candJaMovies[5 + idx * 3],
      candJaMovies[10 + idx],
    ]);
  });

  for (let i = 0; i < 6; i++) {
    b.discover.tv.push(b.addItem({
      kind: "tv",
      palette: "ja",
      genres: [16, 10765],
      lang: "ja",
      date: isoDateDaysAgo(now, 10 + i * 12),
      voteAvg: 8.1 + (i % 3) * 0.15,
      voteCount: 12 + i * 8,
      pop: 34 + (6 - i) * 3,
    }).rec);
    b.discover.movie.push(b.addItem({
      kind: "movie",
      palette: "ja",
      genres: [16, 878],
      lang: "ja",
      date: isoDateDaysAgo(now, 14 + i * 14),
      voteAvg: 8.1 + (i % 3) * 0.15,
      voteCount: 30 + i * 12,
      pop: 32 + (6 - i) * 3,
    }).rec);
  }

  return {
    id: "binge-shift",
    now,
    targetLang: "ja",
    momentumGenre: 16,
    library,
    skipIds: [],
    hiddenNames: [],
    tmdb: { find: b.find, externalIds: b.externalIds, recs: b.recs, discover: b.discover },
  };
}

function buildOneOff(now) {
  const b = createFixtureBuilder(now);
  const library = [];
  addOlderEnDramaThrillerBase(b, now, library);

  // 1 Horror (27) film watched yesterday — guardrail: momentumShare@20 must stay <= 0.10
  const oneOffHorror = b.addItem({
    kind: "movie",
    palette: "en",
    genres: [27],
    lang: "en",
    date: isoDateDaysAgo(now, 310),
    voteAvg: 7.4,
    voteCount: 410,
    pop: 38,
  });
  library.push({
    _id: oneOffHorror.tt,
    type: "movie",
    name: oneOffHorror.rec.title,
    state: { lastWatched: isoTsDaysAgo(now, 1), timesWatched: 1, duration: 6000000, overallTimeWatched: 6000000 },
  });

  const horrorCands = Array.from({ length: 12 }, (_, i) => b.addItem({
    kind: "movie",
    palette: "en",
    genres: i % 2 === 0 ? [27] : [27, 53],
    lang: "en",
    date: isoDateDaysAgo(now, 240 + i * 25),
    voteAvg: 7.5 + (i % 4) * 0.15,
    voteCount: 310 + i * 30,
    pop: 28 + (i % 5) * 4,
  }));
  b.setRecs("movie", oneOffHorror.id, horrorCands.slice(0, 8));

  for (let i = 0; i < 4; i++) {
    b.discover.movie.push(b.addItem({
      kind: "movie",
      palette: "en",
      genres: [27],
      lang: "en",
      date: isoDateDaysAgo(now, 18 + i * 16),
      voteAvg: 7.3 + (i % 3) * 0.2,
      voteCount: 160 + i * 25,
      pop: 48 - i * 3,
    }).rec);
  }

  return {
    id: "one-off",
    now,
    targetLang: null,
    momentumGenre: 27,
    library,
    skipIds: [],
    hiddenNames: [],
    tmdb: { find: b.find, externalIds: b.externalIds, recs: b.recs, discover: b.discover },
  };
}

function buildBulkImport(now) {
  const b = createFixtureBuilder(now);
  const library = [];
  addOlderEnDramaThrillerBase(b, now, library);

  // 10 Documentary (99) titles ALL sharing the exact same lastWatched timestamp 2 days ago (Trakt import / bulk mark)
  const bulkTs = isoTsDaysAgo(now, 2);
  const docs = [];
  for (let i = 0; i < 10; i++) {
    const entry = b.addItem({
      kind: "movie",
      palette: "en",
      genres: [99],
      lang: "en",
      date: isoDateDaysAgo(now, 300 + i * 50),
      voteAvg: 7.8 + (i % 4) * 0.15,
      voteCount: 290 + i * 30,
      pop: 26 + (i % 5) * 4,
    });
    docs.push(entry);
    library.push({
      _id: entry.tt,
      type: "movie",
      name: entry.rec.title,
      state: { lastWatched: bulkTs, timesWatched: 1, duration: 5400000, overallTimeWatched: 5400000 },
    });
  }

  const docCands = Array.from({ length: 16 }, (_, i) => b.addItem({
    kind: "movie",
    palette: "en",
    genres: [99],
    lang: "en",
    date: isoDateDaysAgo(now, 220 + i * 24),
    voteAvg: 7.9 + (i % 3) * 0.15,
    voteCount: 220 + i * 25,
    pop: 14 + (i % 5) * 5,
  }));
  docs.forEach((d, idx) => {
    const peerA = docs[(idx + 1) % docs.length];
    const peerB = docs[(idx + 2) % docs.length];
    b.setRecs("movie", d.id, [
      docCands[idx % 4],
      peerA,
      docCands[4 + (idx % 6)],
      peerB,
      docCands[10 + (idx % 6)],
    ]);
  });

  for (let i = 0; i < 6; i++) {
    b.discover.movie.push(b.addItem({
      kind: "movie",
      palette: "en",
      genres: [99],
      lang: "en",
      date: isoDateDaysAgo(now, 20 + i * 14),
      voteAvg: 7.8 + (i % 3) * 0.15,
      voteCount: 95 + i * 20,
      pop: 32 - i * 2,
    }).rec);
  }

  return {
    id: "bulk-import",
    now,
    targetLang: null,
    momentumGenre: 99,
    library,
    skipIds: [],
    hiddenNames: [],
    tmdb: { find: b.find, externalIds: b.externalIds, recs: b.recs, discover: b.discover },
  };
}

export function buildSyntheticProfiles(now = DEFAULT_NOW) {
  return [
    buildEnCinephile(now),
    buildJaAnimeFan(now),
    buildKoDramaFan(now),
    buildMixedViewer(now),
    buildDramaPlusDistinct(now),
    buildBingeShift(now),
    buildOneOff(now),
    buildBulkImport(now),
  ];
}

function loadDirProfiles(dirPath) {
  const abs = resolve(dirPath);
  const files = readdirSync(abs).filter((f) => f.endsWith(".json")).sort();
  if (!files.length) throw new Error(`No *.json profile fixtures found in ${abs}`);
  return files.map((file) => {
    const raw = JSON.parse(readFileSync(join(abs, file), "utf8"));
    return {
      id: raw.id || file.replace(/\.json$/i, ""),
      ...raw,
    };
  });
}

function optDelta(cur, base) {
  if (cur === null || cur === undefined || base === null || base === undefined) return null;
  return round4(Number(cur) - Number(base));
}

function compareWithBaseline(profiles, baselineData) {
  const baseProfiles = (baselineData && baselineData.profiles) || {};
  const comparison = {};
  let allListsMatch = true;

  for (const p of profiles) {
    const base = baseProfiles[p.id];
    if (!base) {
      allListsMatch = false;
      comparison[p.id] = { missingInBaseline: true, listIdsMatch: false };
      continue;
    }
    const baseList = Array.isArray(base.listIds) ? base.listIds : [];
    const listIdsMatch = JSON.stringify(p.listIds) === JSON.stringify(baseList);
    if (!listIdsMatch) allListsMatch = false;
    const baseSet = new Set(baseList);
    const curSet = new Set(p.listIds);
    const firstDiffIdx = (() => {
      const len = Math.max(p.listIds.length, baseList.length);
      for (let i = 0; i < len; i++) if (p.listIds[i] !== baseList[i]) return i;
      return -1;
    })();

    comparison[p.id] = {
      listIdsMatch,
      firstDiffIdx,
      addedToList: p.listIds.filter((id) => !baseSet.has(id)).length,
      removedFromList: baseList.filter((id) => !curSet.has(id)).length,
      deltaRecall10: round4(p.recall10 - (base.recall10 || 0)),
      deltaRecall20: round4(p.recall20 - (base.recall20 || 0)),
      deltaRecall30: round4(p.recall30 - (base.recall30 || 0)),
      deltaMrr: round4(p.mrr - (base.mrr || 0)),
      deltaFreshCount: p.freshCount - (base.freshCount || 0),
      deltaFreshTargetLangShare: optDelta(p.freshTargetLangShare, base.freshTargetLangShare),
      deltaKlMiscalibration: optDelta(p.klMiscalibration, base.klMiscalibration),
      deltaGenreEntropy: optDelta(p.genreEntropy, base.genreEntropy),
      deltaDominantShare: optDelta(p.dominantShare, base.dominantShare),
      deltaDistinctiveShare: optDelta(p.distinctiveShare, base.distinctiveShare),
      deltaMomentumShare: optDelta(p.momentumShare, base.momentumShare),
      deltaGemShare: optDelta(p.gemShare, base.gemShare),
      deltaMaxSameStem: optDelta(p.maxSameStem, base.maxSameStem),
      deltaAdjacentStemCollisions: optDelta(p.adjacentStemCollisions, base.adjacentStemCollisions),
      deltaCrossRowOverlap: optDelta(p.crossRowOverlap, base.crossRowOverlap),
      deltaAiKlMiscalibration: optDelta(p.aiKlMiscalibration, base.aiKlMiscalibration),
      deltaAiDominantShare: optDelta(p.aiDominantShare, base.aiDominantShare),
      deltaAiMaxSameStem: optDelta(p.aiMaxSameStem, base.aiMaxSameStem),
    };
  }

  return { allListsMatch, profiles: comparison };
}

function fmtSigned(n, digits = 4) {
  if (n === null || n === undefined) return "n/a";
  const sign = n > 0 ? "+" : "";
  return `${sign}${Number(n).toFixed(digits)}`;
}

function fmtOpt(n, digits = 3) {
  return n === null || n === undefined ? "n/a" : Number(n).toFixed(digits);
}

function printHumanReport(report) {
  console.log(`For You Offline Benchmark (${report.sourceMode}) — plugin: ${report.plugin}`);
  console.log("─".repeat(134));
  for (const p of Object.values(report.profiles)) {
    const langStr = p.freshTargetLangShare === null ? "n/a" : `${(p.freshTargetLangShare * 100).toFixed(0)}%(${p.targetLang})`;
    const hyStr = checkHygiene(p) ? "OK" : "FAIL";
    console.log(
      `${p.id.padEnd(19)} | H=${String(p.holdouts).padStart(2)} `
      + `R@20=${p.recall20.toFixed(3)} MRR=${p.mrr.toFixed(3)} | `
      + `KL=${p.klMiscalibration.toFixed(3)} Dom=${p.dominantShare.toFixed(2)} `
      + `Dist=${fmtOpt(p.distinctiveShare, 2).padStart(4)} Mom=${fmtOpt(p.momentumShare, 2).padStart(4)} `
      + `Gem=${p.gemShare.toFixed(2)} Stem=${p.maxSameStem}/${p.adjacentStemCollisions} `
      + `XRow=${fmtOpt(p.crossRowOverlap, 2).padStart(4)} | `
      + `AI:KL=${fmtOpt(p.aiKlMiscalibration, 3)} Dom=${fmtOpt(p.aiDominantShare, 2)} Stem=${p.aiMaxSameStem ?? "-"} | `
      + `lang=${langStr.padEnd(8)} ${hyStr} ${p.medianMs}ms`,
    );
  }
  if (report.comparison) {
    console.log("─".repeat(134));
    console.log(`Baseline comparison (all listIds byte-identical: ${report.comparison.allListsMatch}):`);
    for (const [id, c] of Object.entries(report.comparison.profiles)) {
      if (c.missingInBaseline) {
        console.log(`  ${id.padEnd(19)} | missing in baseline`);
        continue;
      }
      const listStatus = c.listIdsMatch
        ? "listIds=EXACT_MATCH"
        : `listIds=DIFF(idx=${c.firstDiffIdx}, +${c.addedToList}/-${c.removedFromList})`;
      console.log(
        `  ${id.padEnd(19)} | ${listStatus.padEnd(28)} | `
        + `dR@20=${fmtSigned(c.deltaRecall20, 3)} dMRR=${fmtSigned(c.deltaMrr, 3)} `
        + `dKL=${fmtSigned(c.deltaKlMiscalibration, 3)} dDom=${fmtSigned(c.deltaDominantShare, 3)} `
        + `dDist=${fmtSigned(c.deltaDistinctiveShare, 3)} dMom=${fmtSigned(c.deltaMomentumShare, 3)} `
        + `dLang=${fmtSigned(c.deltaFreshTargetLangShare, 3)}`,
      );
    }
  }
}

export async function runBenchmark(opts = {}) {
  const pluginPath = resolve(opts.plugin || join(REPO_ROOT, "dxbi.plugin.js"));
  const pluginSource = readFileSync(pluginPath, "utf8");

  let profiles;
  let sourceMode;
  if (!opts.synthetic && (opts.dir || process.env.VERA_BENCH_DIR)) {
    const dir = opts.dir || process.env.VERA_BENCH_DIR;
    profiles = loadDirProfiles(dir);
    sourceMode = `dir:${resolve(dir)}`;
  } else {
    profiles = buildSyntheticProfiles();
    sourceMode = "synthetic";
  }

  const results = {};
  let hygieneOk = true;
  for (const profile of profiles) {
    const res = await benchmarkProfile(pluginSource, profile, { ai: opts.ai !== false });
    if (!checkHygiene(res)) hygieneOk = false;
    results[profile.id] = res;
  }

  const list = Object.values(results);
  const avg = (fn) => {
    const vals = list.map(fn).filter((v) => typeof v === "number" && Number.isFinite(v));
    return vals.length ? round4(vals.reduce((a, x) => a + x, 0) / vals.length) : null;
  };
  const report = {
    plugin: pluginPath,
    sourceMode,
    hygieneOk,
    summary: {
      profileCount: list.length,
      avgRecall10: avg((x) => x.recall10) ?? 0,
      avgRecall20: avg((x) => x.recall20) ?? 0,
      avgRecall30: avg((x) => x.recall30) ?? 0,
      avgMrr: avg((x) => x.mrr) ?? 0,
      avgFreshCount: avg((x) => x.freshCount) ?? 0,
      avgKlMiscalibration: avg((x) => x.klMiscalibration) ?? 0,
      avgGenreEntropy: avg((x) => x.genreEntropy) ?? 0,
      avgDominantShare: avg((x) => x.dominantShare) ?? 0,
      avgDistinctiveShare: avg((x) => x.distinctiveShare),
      avgGemShare: avg((x) => x.gemShare) ?? 0,
      avgCrossRowOverlap: avg((x) => x.crossRowOverlap),
      avgAiKlMiscalibration: avg((x) => x.aiKlMiscalibration),
      avgAiDominantShare: avg((x) => x.aiDominantShare),
    },
    profiles: results,
  };

  const baselineFile = opts.baseline || opts.compareList;
  if (baselineFile) {
    const baselineData = JSON.parse(readFileSync(resolve(baselineFile), "utf8"));
    report.comparison = compareWithBaseline(list, baselineData);
  }

  return report;
}

async function main() {
  const { values } = parseArgs({
    args: process.argv.slice(2),
    options: {
      synthetic: { type: "boolean", default: false },
      ai: { type: "boolean", default: true },
      dir: { type: "string" },
      plugin: { type: "string" },
      json: { type: "boolean", default: false },
      save: { type: "string" },
      baseline: { type: "string" },
      "compare-list": { type: "string" },
      "strict-list-match": { type: "boolean", default: false },
    },
  });

  const report = await runBenchmark({
    synthetic: values.synthetic,
    ai: values.ai,
    dir: values.dir,
    plugin: values.plugin,
    baseline: values.baseline,
    compareList: values["compare-list"],
  });

  if (values.save) {
    const outPath = resolve(values.save);
    mkdirSync(dirname(outPath), { recursive: true });
    writeFileSync(outPath, JSON.stringify(report, null, 2) + "\n", "utf8");
  }

  if (values.json) {
    process.stdout.write(JSON.stringify(report, null, 2) + "\n");
  } else {
    printHumanReport(report);
  }

  if (!report.hygieneOk) {
    process.stderr.write("Benchmark failed hygiene invariants.\n");
    process.exitCode = 1;
  }
  if (values["strict-list-match"]) {
    if (!report.comparison) {
      process.stderr.write("--strict-list-match requires --baseline or --compare-list.\n");
      process.exitCode = 1;
    } else if (!report.comparison.allListsMatch) {
      process.stderr.write("Strict listIds match failed against baseline.\n");
      process.exitCode = 1;
    }
  }
}

const isEntry = process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isEntry) {
  main().catch((err) => {
    process.stderr.write(`${err && err.stack ? err.stack : err}\n`);
    process.exitCode = 1;
  });
}
