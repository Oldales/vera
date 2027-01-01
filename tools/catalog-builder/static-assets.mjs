// Builds daily static catalog assets (`vera-catalog-static`) from a completed `catalog.sqlite`
// snapshot + R2 blob shards (`episodes/`, `franchises/`, `franchise-by-title/`, `neighbors/`,
// and optional active `semantic/<slot>/` shards).
//
// Output is served directly by Cloudflare Workers Static Assets (free, unlimited, edge-cached,
// zero Worker invocations / zero D1 reads) for default-audience requests. Restricted (`kidsSafe`,
// `maxAge`), 18+ (`includeAdult=1`), custom Browse filters, Moods, Vibe, and For You stay on the
// dynamic `vera-catalog` Worker (`vera/proofs/CatalogStaticSpec.lean`).
//
// Usage:
//   node tools/catalog-builder/static-assets.mjs \
//     --db=.catalog-out/catalog.sqlite \
//     --r2=.catalog-out/r2 \
//     --out=.catalog-static-out \
//     [--semantic=.catalog-cache/semantic] \
//     [--active=.catalog-cache/active.json]

import { DatabaseSync } from "node:sqlite";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  NEIGHBOR_SHARD_BITS,
  SCHEMA_VERSION,
  SHARD_BITS,
  parseTitleId,
  shardOf,
  taxonomyPayload,
} from "../catalog-shared/taxonomy.mjs";
import { manifestUsable } from "../catalog-shared/vector.mjs";
import {
  SELECT_COLS,
  buildCatalogQuery,
  formatTitleRow,
  matchesAudienceMeta,
} from "../catalog-worker/query-builder.js";
import { formatFranchiseStub } from "../catalog-worker/handlers/franchise.js";
import { ANIME_STUDIOS_FILE, FRANCHISE_CHECKED_FILE, MAX_ANIME_STUDIOS } from "./snapshot-writer.mjs";

export const STATIC_VERSION = 1;
export const TV_NOISE_CSV = "10767,10763,10766";
export const BROWSE_PRESET_MEDIAS = Object.freeze(["all", "movie", "tv", "anime"]);
export const BROWSE_PRESET_SORTS = Object.freeze(["score", "popular", "newest", "gem"]);
export const BROWSE_PRESET_PAGES = Object.freeze([1, 2, 3]);
export const BROWSE_PRESET_LIMIT = 24;
// Home's billboard (`s/v1/browse/recent-<list>.json`): the same `/v1/query` params as `recentParams` in vera/reco/catalog.js.
export const RECENT_DAYS = 180;
export const RECENT_LISTS = Object.freeze({
  films: { media: "movie", minScore: "620" },
  series: { media: "tv", isAnime: "0", excludeTvGenres: TV_NOISE_CSV, minScore: "640" },
  anime: { media: "tv", isAnime: "1", excludeTvGenres: TV_NOISE_CSV, minScore: "700" },
});

export function recentListParams(list, nowMs) {
  return {
    ...RECENT_LISTS[list],
    sort: "popular",
    dir: "desc",
    page: "1",
    limit: "60",
    hasImdb: "1",
    releasedAfter: isoUtcDate(nowMs - RECENT_DAYS * 86400000),
    releasedBefore: isoUtcDate(nowMs),
    include: "overview",
  };
}

const DEFAULT_AUDIENCE = Object.freeze({ kidsSafe: false, maxAge: null, includeAdult: false });

const STATIC_HEADERS = `/s/v1/*
  Access-Control-Allow-Origin: *
  Cache-Control: public, max-age=3600, s-maxage=86400
  X-Content-Type-Options: nosniff
`;

function asciiLower(s) {
  return String(s || "").replace(/[A-Z]/g, (c) => c.toLowerCase());
}

function safeJsonArr(raw) {
  if (!raw || typeof raw !== "string") return [];
  try {
    const v = JSON.parse(raw);
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

// Slim neighbor row carrying only the fields read by JS `neighborRow` and Kotlin `parseNeighborRow`
// (~65% smaller than full `formatTitleRow`, keeping static neighbor shards and client RAM tight).
export function formatStaticNeighborRow(r) {
  return {
    id: r.imdb_id || `tmdb:${r.tmdb_id}`,
    catalogId: r.id,
    media: r.media,
    tmdbId: r.tmdb_id,
    imdbId: r.imdb_id || null,
    title: r.title,
    releaseDate: r.release_date || null,
    posterPath: r.poster_path || null,
    genreIds: safeJsonArr(r.genre_ids),
    score: Number(r.score) || 0,
    pop: Number(r.pop) || 0,
    lang: r.lang || null,
    isAdult: false,
    scores: {
      imdb: { v: Number(r.imdb_v) || 0 },
      tmdb: { r: r.tmdb_r ? r.tmdb_r / 100 : 0, v: Number(r.tmdb_v) || 0 },
      al: { v: Number(r.al_v) || 0 },
    },
  };
}

function isoUtcDate(nowMs) {
  const dt = new Date(nowMs);
  const y = dt.getUTCFullYear();
  const m = String(dt.getUTCMonth() + 1).padStart(2, "0");
  const d = String(dt.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function parseFranchiseDateNum(raw) {
  const s = String(raw || "").trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return Number(s.slice(0, 10).replace(/-/g, ""));
  if (/^\d{4}-\d{2}$/.test(s)) return Number(s.replace(/-/g, "")) * 100 + 99;
  if (/^\d{4}$/.test(s)) return Number(s) * 10000 + 9999;
  return null;
}

function loadShardedDir(dir) {
  const out = new Map();
  if (!dir || !existsSync(dir)) return out;
  for (const name of readdirSync(dir)) {
    if (!name.endsWith(".json")) continue;
    const raw = readFileSync(join(dir, name), "utf8");
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") continue;
    for (const [k, v] of Object.entries(parsed)) out.set(k, v);
  }
  return out;
}

/** Main studios by catalog id. R2 directories made before this file existed simply have none. */
export function loadAnimeStudios(r2Dir) {
  const out = new Map();
  const file = r2Dir ? join(r2Dir, ANIME_STUDIOS_FILE) : "";
  if (!file || !existsSync(file)) return out;
  const parsed = JSON.parse(readFileSync(file, "utf8"));
  if (!parsed || typeof parsed !== "object") return out;
  for (const [id, raw] of Object.entries(parsed)) {
    if (!Array.isArray(raw)) continue;
    const studios = raw.filter((s) => typeof s === "string").map((s) => s.trim()).filter(Boolean).slice(0, MAX_ANIME_STUDIOS);
    if (studios.length) out.set(id, studios);
  }
  return out;
}

/**
 * Non-adult anime catalog ids whose AniList relations were evaluated in a complete full build with zero
 * unresolved edges (live AniList may be skipped on a static `frt` miss; live TVDB still runs when configured).
 * Absent in older R2 directories so pre-deploy shards never skip live AniList; a corrupt file stops the build.
 */
export function loadFranchiseChecked(r2Dir) {
  const file = r2Dir ? join(r2Dir, FRANCHISE_CHECKED_FILE) : "";
  if (!file || !existsSync(file)) return new Set();
  const parsed = JSON.parse(readFileSync(file, "utf8"));
  if (!Array.isArray(parsed) || parsed.some((id) => typeof id !== "string")) {
    throw new Error(`${file} is not a list of catalog ids`);
  }
  return new Set(parsed);
}

function indexNeighborPointers(list, selfPk) {
  const byPk = new Map();
  if (!Array.isArray(list)) return byPk;
  for (const n of list.slice(0, 24)) {
    if (!n) continue;
    let pk = Number(n.pk);
    if (!Number.isInteger(pk) || pk <= 0) {
      const parsed = parseTitleId(n.catalogId || n.id);
      if (parsed) pk = parsed.pk;
    }
    if (!Number.isInteger(pk) || pk <= 0 || pk === selfPk || byPk.has(pk)) continue;
    byPk.set(pk, n);
  }
  return byPk;
}

function writeShardBuckets(baseDir, subdir, buckets, bits) {
  const dir = join(baseDir, subdir);
  mkdirSync(dir, { recursive: true });
  const total = 1 << bits;
  let maxBytes = 0;
  let totalBytes = 0;
  let nonEmpty = 0;
  for (let i = 0; i < total; i++) {
    const hex = i.toString(16).padStart(3, "0");
    const obj = buckets.get(hex);
    const json = obj ? JSON.stringify(obj) : "{}";
    if (obj) nonEmpty++;
    const bytes = Buffer.byteLength(json, "utf8");
    if (bytes > maxBytes) maxBytes = bytes;
    totalBytes += bytes;
    writeFileSync(join(dir, `${hex}.json`), json);
  }
  return { shards: total, nonEmpty, maxBytes, totalBytes };
}

/**
 * Generates the complete static catalog asset directory from `dbPath` (`catalog.sqlite`) and
 * `r2Dir` (`episodes/`, `franchises/`, `franchise-by-title/`, `neighbors/`), plus optional
 * active semantic neighbor shards (`semanticDir` + `semanticGeneration`).
 */
export function buildStaticCatalogAssets({
  dbPath,
  r2Dir = "",
  semanticDir = "",
  activePath = "",
  semanticGeneration = null,
  requireR2 = false,
  outDir,
  nowMs = null,
} = {}) {
  if (!dbPath || !existsSync(dbPath)) throw new Error(`Missing catalog SQLite snapshot: ${dbPath}`);
  if (!outDir) throw new Error("Missing --out directory");

  const t0 = Date.now();
  const db = new DatabaseSync(dbPath, { open: true, readOnly: true });

  try {
    const metaRows = db.prepare("SELECT key, value FROM meta").all();
    const metaMap = Object.fromEntries(metaRows.map((r) => [r.key, r.value]));
    const builtAt = metaMap.built_at ? Number(metaMap.built_at) : Date.now();
    const effectiveNowMs = Number.isFinite(Number(nowMs)) && Number(nowMs) > 0 ? Number(nowMs) : builtAt;
    const builtDate = isoUtcDate(effectiveNowMs);

    // Resolve semantic neighbor slot & generation if provided via active.json or direct dir.
    let effSemanticDir = semanticDir || "";
    let effSemanticGen = semanticGeneration || null;
    if (activePath && existsSync(activePath)) {
      const active = JSON.parse(readFileSync(activePath, "utf8"));
      if (manifestUsable(active)) {
        const nb = active.neighbors;
        const slot = (nb && (nb.slot === "a" || nb.slot === "b")) ? nb.slot : "";
        const gen = (nb && nb.generation) || null;
        if (slot && !effSemanticDir && r2Dir) {
          const candidate = join(r2Dir, "semantic", slot);
          if (existsSync(candidate)) effSemanticDir = candidate;
        }
        if (effSemanticDir && !effSemanticGen && gen) effSemanticGen = String(gen);
      } else {
        effSemanticDir = "";
        effSemanticGen = null;
      }
    }

    const titleRows = db.prepare(`SELECT ${SELECT_COLS} FROM titles t ORDER BY t.pk ASC`).all();
    const byPk = new Map();
    const byImdb = new Map();
    const nonAdultFormattedByPk = new Map();
    const byCollectionId = new Map();
    const namesakesByKey = new Map();

    for (const r of titleRows) {
      byPk.set(r.pk, r);
      if (r.imdb_id && !byImdb.has(r.imdb_id)) byImdb.set(r.imdb_id, r);
      if (Number(r.is_adult) === 0) {
        nonAdultFormattedByPk.set(r.pk, formatStaticNeighborRow(r));
        if ((Number(r.pop) || 0) >= 250) {
          const nk = `${r.media}\0${asciiLower(r.title)}`;
          let list = namesakesByKey.get(nk);
          if (!list) { list = []; namesakesByKey.set(nk, list); }
          list.push(r);
        }
      }
      if (r.collection_id) {
        const cid = String(r.collection_id).trim();
        if (cid) {
          let list = byCollectionId.get(cid);
          if (!list) { list = []; byCollectionId.set(cid, list); }
          list.push(r);
        }
      }
    }
    for (const list of namesakesByKey.values()) {
      list.sort((a, b) => ((Number(b.pop) || 0) - (Number(a.pop) || 0)) || ((Number(a.pk) || 0) - (Number(b.pk) || 0)));
    }

    // Preload rich tags (top 30 per title, excluding sub:/kw:), people, and non-adult relations (top 40 per title).
    const tagsByPk = new Map();
    for (const row of db.prepare(
      "SELECT title_pk, tag, source, weight FROM title_tags WHERE tag NOT LIKE 'sub:%' AND tag NOT LIKE 'kw:%' ORDER BY title_pk ASC, weight DESC"
    ).all()) {
      let arr = tagsByPk.get(row.title_pk);
      if (!arr) { arr = []; tagsByPk.set(row.title_pk, arr); }
      if (arr.length < 30) arr.push({ tag: row.tag, source: row.source, weight: row.weight });
    }

    const peopleByPk = new Map();
    for (const row of db.prepare(
      "SELECT title_pk, person_id, name, role, ord FROM title_people ORDER BY title_pk ASC, role ASC, ord ASC"
    ).all()) {
      let arr = peopleByPk.get(row.title_pk);
      if (!arr) { arr = []; peopleByPk.set(row.title_pk, arr); }
      arr.push({ id: row.person_id, name: row.name, role: row.role, ord: row.ord });
    }

    const relsByPk = new Map();
    for (const row of db.prepare(
      "SELECT r.from_pk, r.rel, r.ord, t.id AS target_id, t.imdb_id AS target_imdb, t.media AS target_media, t.title AS target_title, t.year AS target_year, t.poster_path AS target_poster, t.score AS target_score "
      + "FROM title_relations r JOIN titles t ON t.pk = r.to_pk WHERE t.is_adult = 0 ORDER BY r.from_pk ASC, r.ord ASC"
    ).all()) {
      let arr = relsByPk.get(row.from_pk);
      if (!arr) { arr = []; relsByPk.set(row.from_pk, arr); }
      if (arr.length < 40) {
        arr.push({
          rel: row.rel,
          id: row.target_imdb || row.target_id,
          catalogId: row.target_id,
          media: row.target_media,
          title: row.target_title,
          year: row.target_year,
          posterPath: row.target_poster,
          score: row.target_score,
        });
      }
    }

    // 1. Title intelligence shards (`s/v1/t/<000..fff>.json`) — 1:1 with `handleTitle`, keyed by catalogId + imdbId.
    // Two additions that save the apps live requests: `mainStudios` on anime, and `franchiseChecked` on non-adult anime
    // whose AniList relations had zero unresolved edges (`CatalogStaticSpec.liveAnimeCollectionSkipAllowed`; live TVDB still runs).
    const animeStudios = loadAnimeStudios(r2Dir);
    const franchiseChecked = loadFranchiseChecked(r2Dir);
    const titleBuckets = new Map();
    const seenImdb = new Set();
    const putTitle = (key, payload) => {
      const sh = shardOf(key, NEIGHBOR_SHARD_BITS);
      let bucket = titleBuckets.get(sh);
      if (!bucket) { bucket = {}; titleBuckets.set(sh, bucket); }
      bucket[key] = payload;
    };
    for (const r of titleRows) {
      const item = formatTitleRow(r, { includeOverview: true });
      item.sourceMaterial = r.source_material || null;
      item.richTags = tagsByPk.get(r.pk) || [];
      item.people = peopleByPk.get(r.pk) || [];
      item.relations = relsByPk.get(r.pk) || [];
      const nk = `${r.media}\0${asciiLower(r.title)}`;
      const cand = namesakesByKey.get(nk) || [];
      const namesakes = [];
      for (const n of cand) {
        if (n.pk === r.pk) continue;
        namesakes.push({
          id: n.imdb_id || n.id,
          catalogId: n.id,
          title: n.title,
          year: n.year,
          runtime: n.runtime,
          net: n.net,
          status: n.status,
        });
        if (namesakes.length >= 10) break;
      }
      item.namesakes = namesakes;
      const mainStudios = Number(r.is_anime) === 1 && Number(r.is_adult) === 0 ? animeStudios.get(r.id) : null;
      if (mainStudios) item.mainStudios = mainStudios;
      if (Number(r.is_anime) === 1 && Number(r.is_adult) === 0 && franchiseChecked.has(r.id)) item.franchiseChecked = true;
      putTitle(r.id, item);
      if (r.imdb_id && /^tt\d{5,12}$/.test(r.imdb_id) && !seenImdb.has(r.imdb_id)) {
        seenImdb.add(r.imdb_id);
        putTitle(r.imdb_id, item);
      }
    }

    // 2. Episode curve shards (`s/v1/ep/<000..3ff>.json`) — omitted when R2 episodes input is absent so clients fail open.
    const episodeMap = loadShardedDir(r2Dir ? join(r2Dir, "episodes") : "");
    const hasEpisodes = episodeMap.size > 0;
    const epBuckets = new Map();
    if (hasEpisodes) {
      for (const [k, v] of episodeMap) {
        const sh = shardOf(k, SHARD_BITS);
        let bucket = epBuckets.get(sh);
        if (!bucket) { bucket = {}; epBuckets.set(sh, bucket); }
        bucket[k] = v;
      }
    }

    // 3. Pre-hydrated default-audience (`is_adult = 0`) neighbor shards (`s/v1/nb/<000..fff>.json`)
    const rawNeighborsMap = loadShardedDir(r2Dir ? join(r2Dir, "neighbors") : "");
    const hasNeighbors = rawNeighborsMap.size > 0;
    const rawSemanticMap = effSemanticDir && existsSync(effSemanticDir) ? loadShardedDir(effSemanticDir) : new Map();
    const hasSemantic = hasNeighbors && rawSemanticMap.size > 0 && !!effSemanticGen;
    const nbBuckets = new Map();
    if (hasNeighbors) {
      for (const r of titleRows) {
        const metaByPk = indexNeighborPointers(rawNeighborsMap.get(r.id), r.pk);
        const semByPk = hasSemantic ? indexNeighborPointers(rawSemanticMap.get(r.id), r.pk) : new Map();
        const neighbors = [];
        for (const [pk, meta] of metaByPk) {
          const item = nonAdultFormattedByPk.get(pk);
          if (!item) continue;
          neighbors.push({
            ...item,
            sim: Number(meta.sim) || 0,
            ...(meta.rel ? { rel: meta.rel } : {}),
            why: Array.isArray(meta.why) ? meta.why : [],
          });
        }
        const entry = {
          id: r.imdb_id || r.id,
          catalogId: r.id,
          neighbors,
        };
        if (hasSemantic) {
          const semantic = [];
          for (const [pk, n] of semByPk) {
            const item = nonAdultFormattedByPk.get(pk);
            if (item) semantic.push({ ...item, sim: Number(n.sim) || 0 });
          }
          entry.semantic = semantic;
          entry.semanticGeneration = effSemanticGen;
        }
        const sh = shardOf(r.id, NEIGHBOR_SHARD_BITS);
        let bucket = nbBuckets.get(sh);
        if (!bucket) { bucket = {}; nbBuckets.set(sh, bucket); }
        bucket[r.id] = entry;
      }
    }

    // 4. Pre-hydrated default-audience (`is_adult = 0`) franchise shards (`s/v1/fr/` + `s/v1/frt/`)
    const franchisesMap = loadShardedDir(r2Dir ? join(r2Dir, "franchises") : "");
    const frByTitleRaw = loadShardedDir(r2Dir ? join(r2Dir, "franchise-by-title") : "");
    const hasFranchises = franchisesMap.size > 0 && frByTitleRaw.size > 0;

    if (requireR2 && (!hasEpisodes || !hasNeighbors || !hasFranchises)) {
      throw new Error(
        `--require-r2 set but R2 inputs incomplete (episodes=${hasEpisodes}, neighbors=${hasNeighbors}, franchises=${hasFranchises})`
      );
    }

    const frBuckets = new Map();
    const frtBuckets = new Map();
    if (hasFranchises) {
      const resolveCanonicalCid = (rawCid) => {
        let cid = String(rawCid || "").trim();
        if (!cid) return "";
        if (!franchisesMap.has(cid) && cid.startsWith("tmdb_col:")) {
          const alias = frByTitleRaw.get(cid);
          if (typeof alias === "string" && alias.trim() && alias.trim() !== cid) {
            cid = alias.trim();
          }
        }
        return cid;
      };

      const frtEntries = new Map();
      for (const [k, v] of frByTitleRaw) {
        if (typeof v !== "string" || !v.trim()) continue;
        const cid = resolveCanonicalCid(v);
        if (cid) frtEntries.set(k, cid);
      }
      for (const r of titleRows) {
        if (!r.collection_id) continue;
        const cid = resolveCanonicalCid(r.collection_id);
        if (!cid) continue;
        if (!frtEntries.has(r.id)) frtEntries.set(r.id, cid);
        if (r.imdb_id && !frtEntries.has(r.imdb_id)) frtEntries.set(r.imdb_id, cid);
      }

      const allCids = new Set([...franchisesMap.keys()]);
      for (const cid of byCollectionId.keys()) {
        const resolved = resolveCanonicalCid(cid);
        if (resolved) allCids.add(resolved);
      }

      const emittedFrCids = new Set();
      for (const cid of allCids) {
        const meta = franchisesMap.get(cid) || null;
        const metaItems = Array.isArray(meta && meta.items) ? meta.items.slice(0, 100) : [];
        const metaPks = new Set();
        const metaImdbs = new Set();
        const metaTmdbColByPk = new Map();
        const metaTmdbColByImdb = new Map();
        for (const m of metaItems) {
          if (!m) continue;
          let pk = Number(m.pk);
          if (!(Number.isInteger(pk) && pk > 0) && typeof m.catalogId === "string") {
            const parsed = parseTitleId(m.catalogId);
            if (parsed) pk = parsed.pk;
          }
          const imdb = m.imdbId || (/^tt\d{5,12}$/.test(String(m.id || "")) ? String(m.id) : null);
          if (m.tmdbCol) {
            if (Number.isInteger(pk) && pk > 0) metaTmdbColByPk.set(pk, String(m.tmdbCol));
            if (imdb) metaTmdbColByImdb.set(imdb, String(m.tmdbCol));
          }
          if (Number.isInteger(pk) && pk > 0) metaPks.add(pk);
          else if (imdb) metaImdbs.add(imdb);
        }
        const metaAliases = Array.isArray(meta && meta.aliases)
          ? meta.aliases.map((a) => String(a || "").trim()).filter((a) => a && a.length <= 64)
          : [];
        const d1RowByPk = new Map();
        for (const c of new Set([cid, ...metaAliases])) {
          for (const r of byCollectionId.get(c) || []) d1RowByPk.set(r.pk, r);
        }
        for (const pk of metaPks) {
          const r = byPk.get(pk);
          if (r) d1RowByPk.set(r.pk, r);
        }
        for (const imdb of metaImdbs) {
          const r = byImdb.get(imdb);
          if (r) d1RowByPk.set(r.pk, r);
        }
        const d1Rows = [...d1RowByPk.values()];
        if (!d1Rows.length && !meta) continue;

        const d1Pks = new Set();
        const d1Imdbs = new Set();
        const seenKeys = new Set();
        const items = [];
        for (const r of d1Rows) {
          d1Pks.add(r.pk);
          if (r.imdb_id) d1Imdbs.add(r.imdb_id);
          const passes = matchesAudienceMeta({
            isAdult: r.is_adult,
            kidsBlocked: r.kids_blocked,
            kidsSafe: r.kids_safe,
            unratedKidsSafe: r.unrated_kids_safe,
            ageRating: r.age_rating,
          }, DEFAULT_AUDIENCE);
          if (!passes) continue;
          const formatted = formatTitleRow(r);
          const tmdbCol = metaTmdbColByPk.get(r.pk)
            || (r.imdb_id ? metaTmdbColByImdb.get(r.imdb_id) : null)
            || (typeof r.collection_id === "string" && r.collection_id.startsWith("tmdb_col:") ? r.collection_id : null);
          if (tmdbCol) formatted.tmdbCol = tmdbCol;
          const key = `${formatted.media}:${formatted.imdbId || formatted.id}`;
          if (!seenKeys.has(key)) {
            seenKeys.add(key);
            items.push(formatted);
          }
        }
        for (const s of metaItems) {
          if (!s) continue;
          const pk = Number(s.pk) || 0;
          const imdb = s.imdbId || (/^tt\d{5,12}$/.test(String(s.id || "")) ? String(s.id) : null);
          if ((pk > 0 && d1Pks.has(pk)) || (imdb && d1Imdbs.has(imdb))) continue;
          if (!s.stub && s.kidsBlocked === undefined) continue;
          const stubIsAdult = s.isAdult !== undefined
            ? (Number(s.isAdult) ? 1 : 0)
            : (!s.stub && Number(s.kidsBlocked ?? 1) !== 0 ? 1 : 0);
          const passes = matchesAudienceMeta({
            isAdult: stubIsAdult,
            kidsBlocked: s.kidsBlocked ?? 1,
            kidsSafe: s.kidsSafe ?? 0,
            unratedKidsSafe: s.unratedKidsSafe ?? 0,
            ageRating: s.ageRating ?? null,
          }, DEFAULT_AUDIENCE);
          if (!passes) continue;
          const formatted = formatFranchiseStub(s);
          const key = `${formatted.media}:${formatted.imdbId || formatted.id}`;
          if (!seenKeys.has(key)) {
            seenKeys.add(key);
            items.push(formatted);
          }
        }
        items.sort((a, b) => {
          const da = parseFranchiseDateNum(a.releaseDate);
          const dbDate = parseFranchiseDateNum(b.releaseDate);
          if (da != null && dbDate != null) {
            if (da !== dbDate) return da - dbDate;
          } else if (da != null) return -1;
          else if (dbDate != null) return 1;
          const ia = String(a.imdbId || a.id || "");
          const ib = String(b.imdbId || b.id || "");
          return ia < ib ? -1 : ia > ib ? 1 : 0;
        });
        const sh = shardOf(cid, SHARD_BITS);
        let bucket = frBuckets.get(sh);
        if (!bucket) { bucket = {}; frBuckets.set(sh, bucket); }
        bucket[cid] = {
          schemaVersion: SCHEMA_VERSION,
          collectionId: cid,
          name: (meta && meta.name) || null,
          items,
        };
        emittedFrCids.add(cid);
      }

      let droppedFrt = 0;
      for (const [k, cid] of frtEntries) {
        if (!emittedFrCids.has(cid)) { droppedFrt++; continue; }
        const sh = shardOf(k, SHARD_BITS);
        let bucket = frtBuckets.get(sh);
        if (!bucket) { bucket = {}; frtBuckets.set(sh, bucket); }
        bucket[k] = cid;
      }
      if (droppedFrt > 0) {
        console.warn(`[static-assets] dropped ${droppedFrt} dangling franchise-by-title pointer(s) with no matching fr entry`);
      }
    }

    // 5. Default unfiltered Browse presets (`s/v1/browse/<media>-<sort>-p<page>.json`)
    rmSync(outDir, { recursive: true, force: true });
    const v1Dir = join(outDir, "s", "v1");
    const browseDir = join(v1Dir, "browse");
    mkdirSync(browseDir, { recursive: true });

    let browseCount = 0;
    let browseBytes = 0;
    const writeBrowse = (name, sp, { includeOverview = false } = {}) => {
      const built = buildCatalogQuery(sp, effectiveNowMs);
      if (built.error) throw new Error(`Preset ${name} failed: ${built.error}`);
      const rows = db.prepare(built.sql).all(...built.args);
      const json = JSON.stringify({
        schemaVersion: SCHEMA_VERSION,
        page: built.page,
        limit: built.limit,
        more: rows.length > built.limit && built.page < 50,
        sort: built.sort,
        dir: built.dir,
        gems: !!built.gemsOnly,
        items: rows.slice(0, built.limit).map((r) => formatTitleRow(r, { includeOverview })),
      });
      writeFileSync(join(browseDir, `${name}.json`), json);
      browseCount++;
      browseBytes += Buffer.byteLength(json, "utf8");
    };
    for (const mediaKey of BROWSE_PRESET_MEDIAS) {
      for (const sort of BROWSE_PRESET_SORTS) {
        for (const page of BROWSE_PRESET_PAGES) {
          const sp = new URLSearchParams();
          sp.set("media", mediaKey === "anime" ? "tv" : mediaKey);
          if (mediaKey === "anime") sp.set("isAnime", "1");
          if (mediaKey !== "movie") sp.set("excludeTvGenres", TV_NOISE_CSV);
          sp.set("sort", sort);
          sp.set("dir", "desc");
          sp.set("page", String(page));
          sp.set("limit", String(BROWSE_PRESET_LIMIT));
          sp.set("hasImdb", "1");
          sp.set("releasedBefore", builtDate);
          writeBrowse(`${mediaKey}-${sort}-p${page}`, sp);
        }
      }
    }
    for (const list of Object.keys(RECENT_LISTS)) {
      writeBrowse(`recent-${list}`, new URLSearchParams(recentListParams(list, effectiveNowMs)), { includeOverview: true });
    }

    // 5b. Compact bidirectional non-adult TMDB<->IMDb ID map (`s/v1/ids.json`, ~180 KB brotli for 54k titles).
    // Strictly omits `is_adult = 1` rows (`CatalogStaticSpec.staticIdMapIncludes`), caps numeric IDs at signed
    // 32-bit int max (`0x7fffffff`) so JS `Int32Array` and Kotlin `IntArray` stay lossless without overflow,
    // and sorts each array by ascending `tmdb_id` for O(log N) binary search with zero load-time sorting.
    const MAX_INT32 = 0x7fffffff;
    const moviePairs = [];
    const tvPairs = [];
    const seenMovieTmdb = new Set();
    const seenTvTmdb = new Set();
    for (const r of titleRows) {
      if (Number(r.is_adult) !== 0) continue;
      const tid = Number(r.tmdb_id);
      if (!Number.isInteger(tid) || tid <= 0 || tid > MAX_INT32) continue;
      const imdb = typeof r.imdb_id === "string" ? r.imdb_id.trim() : "";
      if (!/^tt\d{7,10}$/.test(imdb)) continue;
      const digits = imdb.slice(2);
      const imdbNum = Number(digits);
      if (!Number.isInteger(imdbNum) || imdbNum <= 0 || imdbNum > MAX_INT32 || String(imdbNum).padStart(7, "0") !== digits) continue;
      if (r.media === "movie") {
        if (seenMovieTmdb.has(tid)) continue;
        seenMovieTmdb.add(tid);
        moviePairs.push([tid, imdbNum]);
      } else if (r.media === "tv") {
        if (seenTvTmdb.has(tid)) continue;
        seenTvTmdb.add(tid);
        tvPairs.push([tid, imdbNum]);
      }
    }
    moviePairs.sort((a, b) => a[0] - b[0]);
    tvPairs.sort((a, b) => a[0] - b[0]);
    const movieIdPairs = [];
    for (const [tid, inum] of moviePairs) movieIdPairs.push(tid, inum);
    const tvIdPairs = [];
    for (const [tid, inum] of tvPairs) tvIdPairs.push(tid, inum);
    const idsJson = JSON.stringify({ v: STATIC_VERSION, m: movieIdPairs, t: tvIdPairs });
    const idsBytes = Buffer.byteLength(idsJson, "utf8");
    writeFileSync(join(v1Dir, "ids.json"), idsJson);

    // 6. Emit shards (omitting any R2-backed group whose source shards were not supplied so clients fail open), meta.json, and `_headers`
    const emptyStats = { shards: 0, nonEmpty: 0, maxBytes: 0, totalBytes: 0 };
    const tStats = writeShardBuckets(v1Dir, "t", titleBuckets, NEIGHBOR_SHARD_BITS);
    const epStats = hasEpisodes ? writeShardBuckets(v1Dir, "ep", epBuckets, SHARD_BITS) : emptyStats;
    const nbStats = hasNeighbors ? writeShardBuckets(v1Dir, "nb", nbBuckets, NEIGHBOR_SHARD_BITS) : emptyStats;
    const frStats = hasFranchises ? writeShardBuckets(v1Dir, "fr", frBuckets, SHARD_BITS) : emptyStats;
    const frtStats = hasFranchises ? writeShardBuckets(v1Dir, "frt", frtBuckets, SHARD_BITS) : emptyStats;

    const metaPayload = {
      schemaVersion: SCHEMA_VERSION,
      staticVersion: STATIC_VERSION,
      catalogVersion: metaMap.catalog_version || null,
      builtAt,
      builtDate,
      titleCount: titleRows.length,
      hasEpisodes,
      hasNeighbors,
      hasFranchises,
      semanticGeneration: hasSemantic ? effSemanticGen : null,
      shards: {
        t: NEIGHBOR_SHARD_BITS,
        ep: SHARD_BITS,
        nb: NEIGHBOR_SHARD_BITS,
        fr: SHARD_BITS,
        frt: SHARD_BITS,
      },
      browse: {
        medias: BROWSE_PRESET_MEDIAS,
        sorts: BROWSE_PRESET_SORTS,
        pages: BROWSE_PRESET_PAGES,
        limit: BROWSE_PRESET_LIMIT,
        tvNoise: TV_NOISE_CSV,
        recent: Object.keys(RECENT_LISTS),
      },
      taxonomy: taxonomyPayload(),
    };
    writeFileSync(join(v1Dir, "meta.json"), JSON.stringify(metaPayload));
    writeFileSync(join(outDir, "_headers"), STATIC_HEADERS);

    const totalFiles = 3 + browseCount + tStats.shards + epStats.shards + nbStats.shards + frStats.shards + frtStats.shards;
    const totalBytes = idsBytes + browseBytes + tStats.totalBytes + epStats.totalBytes + nbStats.totalBytes + frStats.totalBytes + frtStats.totalBytes;

    return {
      catalogVersion: metaPayload.catalogVersion,
      builtDate,
      titleCount: titleRows.length,
      hasSemantic,
      semanticGeneration: metaPayload.semanticGeneration,
      totalFiles,
      totalBytes,
      elapsedMs: Date.now() - t0,
      groups: {
        t: tStats,
        ep: epStats,
        nb: nbStats,
        fr: frStats,
        frt: frtStats,
        ids: { files: 1, moviePairs: movieIdPairs.length / 2, tvPairs: tvIdPairs.length / 2, totalBytes: idsBytes },
        browse: { files: browseCount, totalBytes: browseBytes },
      },
    };
  } finally {
    db.close();
  }
}

function parseArgs(argv) {
  const opts = { dbPath: "", r2Dir: "", semanticDir: "", activePath: "", semanticGeneration: null, requireR2: false, outDir: "" };
  for (const arg of argv) {
    if (!arg.startsWith("--")) continue;
    const eq = arg.indexOf("=");
    const k = eq > 0 ? arg.slice(2, eq) : arg.slice(2);
    const v = eq > 0 ? arg.slice(eq + 1) : "true";
    if (k === "db") opts.dbPath = resolve(v);
    else if (k === "r2") opts.r2Dir = resolve(v);
    else if (k === "semantic") opts.semanticDir = resolve(v);
    else if (k === "active") opts.activePath = resolve(v);
    else if (k === "semantic-gen") opts.semanticGeneration = v;
    else if (k === "require-r2") opts.requireR2 = v !== "false";
    else if (k === "out") opts.outDir = resolve(v);
  }
  return opts;
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const opts = parseArgs(process.argv.slice(2));
  if (!opts.dbPath || !opts.outDir) {
    console.error("Usage: static-assets.mjs --db=<catalog.sqlite> --out=<outDir> [--r2=<r2Dir>] [--semantic=<semanticDir>] [--active=<active.json>]");
    process.exit(1);
  }
  const summary = buildStaticCatalogAssets(opts);
  console.log(JSON.stringify(summary, null, 2));
}
