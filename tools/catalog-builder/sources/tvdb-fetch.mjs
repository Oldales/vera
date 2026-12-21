// TVDB v4 franchise ingestion and TMDB collection extra-part discovery with SQLite caching.

import { existsSync, readFileSync } from "node:fs";
import { titlePk } from "../../catalog-shared/taxonomy.mjs";
import { normalizeTmdbDetail } from "./tmdb.mjs";
import {
  ENTITY_CACHE_TTL_MS,
  IMDB_RE,
  LIST_CACHE_TTL_MS,
  STUB_TMDB_TTL_MS,
  TMDB_COLLECTION_TTL_MS,
  TVDB_LIST_MAX_ENTITIES,
  createTvdbClient,
  ensureTvdbCacheTables,
  isTvdbEditorialList,
  isValidTvdbData,
  normalizeReleaseDate,
  preferMorePreciseDate,
  tvdbImdbOf,
  tvdbPosterUrl,
} from "./tvdb-client.mjs";

async function runPool(items, concurrency, worker) {
  let cursor = 0;
  const count = Math.min(concurrency, Math.max(1, items.length));
  await Promise.all(Array.from({ length: count }, async () => {
    while (true) {
      const idx = cursor++;
      if (idx >= items.length) break;
      await worker(items[idx]);
    }
  }));
}

function loadTvdbFixture(fixturePath) {
  const raw = JSON.parse(readFileSync(fixturePath, "utf8"));
  const lists = Array.isArray(raw) ? raw : (Array.isArray(raw && raw.lists) ? raw.lists : []);
  const parsed = lists
    .filter((l) => l && l.isOfficial !== false && Number(l.id) > 0 && !isTvdbEditorialList(l))
    .map((l) => ({
      listId: Number(l.id),
      collectionId: `tvdb:${Number(l.id)}`,
      name: String(l.name || "").trim(),
      isOfficial: true,
      entities: (Array.isArray(l.entities) ? l.entities : [])
        .filter((e) => e && IMDB_RE.test(String(e.imdbId || "").trim()))
        .map((e) => ({
          media: e.media === "movie" || e.type === "movie" ? "movie" : "tv",
          imdbId: String(e.imdbId).trim(),
          tvdbId: Number(e.tvdbId) || null,
          name: String(e.name || e.title || "").trim(),
          releaseDate: normalizeReleaseDate(e.releaseDate),
          posterUrl: typeof e.posterUrl === "string" ? e.posterUrl : null,
        })),
    }))
    .filter((l) => l.name && l.entities.length >= 2 && l.entities.length <= TVDB_LIST_MAX_ENTITIES);
  return {
    lists: parsed,
    failed: false,
    stats: { skipped: false, loginFailed: false, failedPages: 0, failedLists: 0, failedEntities: 0, totalLists: parsed.length, totalEntities: 0 },
  };
}

/**
 * Loads official non-editorial TVDB v4 franchise lists (2..40 entities) from offline fixture JSON
 * or live TVDB v4 API with persistent SQLite caching (`tvdb_lists` + `tvdb_entities`).
 * Never throws on TVDB outages and never caches failed responses; returns `{ lists, failed, stats }`.
 */
export async function loadTvdbFranchises({
  apiKey = "",
  cacheDb = null,
  fixturePath = null,
  fetchFn = globalThis.fetch,
  existingTvdbSeriesMap = new Map(),
  concurrency = 6,
  maxPages = 200,
  minDelayMs = 35,
  nowMs = Date.now(),
} = {}) {
  if (fixturePath && existsSync(fixturePath)) {
    return loadTvdbFixture(fixturePath);
  }

  const key = String(apiKey || "").trim();
  if (!key) {
    return {
      lists: [],
      failed: false,
      stats: { skipped: true, loginFailed: false, failedPages: 0, failedLists: 0, failedEntities: 0, totalLists: 0, totalEntities: 0 },
    };
  }

  ensureTvdbCacheTables(cacheDb);
  const getListStmt = cacheDb ? cacheDb.prepare("SELECT name, payload_json, fetched_at FROM tvdb_lists WHERE list_id = ?") : null;
  const putListStmt = cacheDb
    ? cacheDb.prepare("INSERT INTO tvdb_lists (list_id, name, is_official, payload_json, fetched_at) VALUES (?, ?, 1, ?, ?) ON CONFLICT(list_id) DO UPDATE SET name=excluded.name, payload_json=excluded.payload_json, fetched_at=excluded.fetched_at")
    : null;
  const getEntStmt = cacheDb ? cacheDb.prepare("SELECT imdb_id, name, release_date, poster_url, fetched_at FROM tvdb_entities WHERE key = ?") : null;
  const putEntStmt = cacheDb
    ? cacheDb.prepare("INSERT INTO tvdb_entities (key, media, tvdb_id, imdb_id, name, release_date, poster_url, fetched_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(key) DO UPDATE SET imdb_id=excluded.imdb_id, name=excluded.name, release_date=excluded.release_date, poster_url=excluded.poster_url, fetched_at=excluded.fetched_at")
    : null;

  const client = createTvdbClient(key, { fetchFn, minDelayMs });
  const officialMeta = [];
  let loginFailed = false;
  let failedPages = 0;
  for (let page = 0; page < maxPages; page++) {
    const res = await client.get(`lists?page=${page}`);
    if (!res.ok) {
      if (res.loginFailed) loginFailed = true;
      failedPages++;
      break;
    }
    const payload = res.data;
    const badStatus = payload && payload.status && String(payload.status).toLowerCase() !== "success";
    if (!payload || !Array.isArray(payload.data) || badStatus) {
      failedPages++;
      break;
    }
    if (!payload.data.length) {
      if (page === 0) failedPages++;
      break;
    }
    for (const l of payload.data) {
      if (!l || l.isOfficial !== true || !(Number(l.id) > 0) || isTvdbEditorialList(l)) continue;
      officialMeta.push({ id: Number(l.id), name: String(l.name || "").trim() });
    }
    if (!payload.links || !payload.links.next) break;
  }

  if (loginFailed || failedPages > 0) {
    return {
      lists: [],
      failed: true,
      stats: {
        skipped: false,
        loginFailed,
        failedPages,
        failedLists: 0,
        failedEntities: 0,
        totalLists: officialMeta.length,
        totalEntities: 0,
      },
    };
  }

  const rawLists = [];
  let failedLists = 0;
  await runPool(officialMeta, concurrency, async (m) => {
    let ents = null;
    let staleEnts = null;
    let name = m.name;
    const cached = getListStmt ? getListStmt.get(m.id) : null;
    if (cached) {
      try {
        const parsed = JSON.parse(cached.payload_json);
        if (Array.isArray(parsed)) {
          if (nowMs - Number(cached.fetched_at) < LIST_CACHE_TTL_MS) {
            ents = parsed;
            name = cached.name || name;
          } else {
            staleEnts = { ents: parsed, name: cached.name || name };
          }
        }
      } catch {
        ents = null;
      }
    }
    if (!ents) {
      const ext = await client.get(`lists/${m.id}/extended`);
      if (!ext.ok) {
        if (ext.loginFailed) loginFailed = true;
        if (!staleEnts) { failedLists++; return; }
        ents = staleEnts.ents;
        name = staleEnts.name;
      } else if (ext.notFound) {
        return;
      } else {
        const d = isValidTvdbData(ext.data, m.id) ? ext.data.data : null;
        const rawEntities = d && (d.entities === null ? [] : (Array.isArray(d.entities) ? d.entities : null));
        if (!d || !rawEntities) {
          if (!staleEnts) { failedLists++; return; }
          ents = staleEnts.ents;
          name = staleEnts.name;
        } else {
          const parsedEnts = rawEntities
            .filter((e) => e && (Number(e.seriesId) > 0 || Number(e.movieId) > 0))
            .sort((a, b) => (Number(a.order) || 0) - (Number(b.order) || 0))
            .map((e) => (Number(e.seriesId) > 0
              ? { media: "tv", tvdbId: Number(e.seriesId) }
              : { media: "movie", tvdbId: Number(e.movieId) }));
          if (parsedEnts.length === 0 && staleEnts && staleEnts.ents.length >= 2) {
            ents = staleEnts.ents;
            name = staleEnts.name;
          } else {
            name = String(d.name || name).trim();
            ents = parsedEnts;
            if (putListStmt) putListStmt.run(m.id, name, JSON.stringify(ents), nowMs);
          }
        }
      }
    }
    if (ents.length >= 2 && ents.length <= TVDB_LIST_MAX_ENTITIES && !isTvdbEditorialList({ name })) {
      rawLists.push({ listId: m.id, name, rawEnts: ents });
    }
  });

  const unresolved = new Map();
  const resolvedMap = new Map();
  for (const l of rawLists) {
    for (const e of l.rawEnts) {
      const ek = `${e.media}:${e.tvdbId}`;
      if (resolvedMap.has(ek) || unresolved.has(ek)) continue;
      if (e.media === "tv" && existingTvdbSeriesMap.has(e.tvdbId)) {
        const rec = existingTvdbSeriesMap.get(e.tvdbId);
        if (rec && rec.imdb_id && IMDB_RE.test(rec.imdb_id)) {
          resolvedMap.set(ek, {
            media: "tv",
            tvdbId: e.tvdbId,
            imdbId: rec.imdb_id,
            name: rec.title,
            releaseDate: rec.release_date || null,
            posterUrl: null,
          });
          continue;
        }
      }
      const cached = getEntStmt ? getEntStmt.get(ek) : null;
      if (cached && nowMs - Number(cached.fetched_at) < ENTITY_CACHE_TTL_MS) {
        if (cached.imdb_id && IMDB_RE.test(cached.imdb_id)) {
          resolvedMap.set(ek, {
            media: e.media,
            tvdbId: e.tvdbId,
            imdbId: cached.imdb_id,
            name: cached.name || "",
            releaseDate: normalizeReleaseDate(cached.release_date),
            posterUrl: cached.poster_url || null,
          });
        }
        continue;
      }
      unresolved.set(ek, { ...e, staleCached: cached || null });
    }
  }

  const entQueue = [...unresolved.values()];
  let failedEntities = 0;
  await runPool(entQueue, concurrency, async (e) => {
    const ek = `${e.media}:${e.tvdbId}`;
    const ep = e.media === "tv" ? `series/${e.tvdbId}/extended?short=true` : `movies/${e.tvdbId}/extended?short=true`;
    const res = await client.get(ep);
    const badEntityPayload = res.ok && !res.notFound && !isValidTvdbData(res.data, e.tvdbId);
    if (!res.ok || badEntityPayload) {
      if (res.loginFailed) loginFailed = true;
      if (e.staleCached) {
        if (e.staleCached.imdb_id && IMDB_RE.test(e.staleCached.imdb_id)) {
          resolvedMap.set(ek, {
            media: e.media,
            tvdbId: e.tvdbId,
            imdbId: e.staleCached.imdb_id,
            name: e.staleCached.name || "",
            releaseDate: normalizeReleaseDate(e.staleCached.release_date),
            posterUrl: e.staleCached.poster_url || null,
          });
        }
        return;
      }
      failedEntities++;
      return;
    }
    const d = !res.notFound && res.data ? res.data.data : null;
    const imdbId = tvdbImdbOf(d);
    const name = String((d && d.name) || "").trim();
    const releaseDate = normalizeReleaseDate(
      (d && (d.firstAired || (d.first_release && d.first_release.date) || d.year)) || null,
    );
    const posterUrl = tvdbPosterUrl(d && d.image);
    if (putEntStmt) putEntStmt.run(ek, e.media, e.tvdbId, imdbId || null, name || null, releaseDate || null, posterUrl || null, nowMs);
    if (imdbId) {
      resolvedMap.set(ek, { media: e.media, tvdbId: e.tvdbId, imdbId, name, releaseDate, posterUrl });
    }
  });

  const out = [];
  for (const l of rawLists) {
    const entities = [];
    const seen = new Set();
    for (const e of l.rawEnts) {
      const hit = resolvedMap.get(`${e.media}:${e.tvdbId}`);
      if (!hit || !IMDB_RE.test(hit.imdbId) || seen.has(hit.imdbId)) continue;
      seen.add(hit.imdbId);
      entities.push(hit);
    }
    if (entities.length >= 2 && entities.length <= TVDB_LIST_MAX_ENTITIES) {
      out.push({
        listId: l.listId,
        collectionId: `tvdb:${l.listId}`,
        name: l.name,
        isOfficial: true,
        entities,
      });
    }
  }

  const listFailLimit = officialMeta.length > 0 ? Math.max(2, Math.floor(officialMeta.length * 0.02)) : 0;
  const entFailLimit = entQueue.length > 0 ? Math.max(5, Math.floor(entQueue.length * 0.02)) : 0;
  const failed = loginFailed
    || failedPages > 0
    || (officialMeta.length > 0 && failedLists > listFailLimit)
    || (entQueue.length > 0 && failedEntities > entFailLimit)
    || (officialMeta.length <= 2 && failedLists > 0)
    || (entQueue.length <= 5 && failedEntities > 0);

  return {
    lists: out,
    failed,
    stats: {
      skipped: false,
      loginFailed,
      failedPages,
      failedLists,
      failedEntities,
      totalLists: officialMeta.length,
      totalEntities: entQueue.length,
    },
  };
}

/**
 * Fetches TMDB `/3/collection/:id` (cached 7d in `tmdb_collections`) for every movie collection
 * in `tmdbCollections` so upcoming and sub-threshold sequels absent from D1 are added to `col.extraParts`.
 */
export async function fetchTmdbCollectionExtraParts({
  tmdbCollections,
  recordsByPk,
  tmdbClient = null,
  tmdbCache = null,
  concurrency = 6,
  nowMs = Date.now(),
} = {}) {
  if (!tmdbCollections || !tmdbCollections.size) return { checked: 0, added: 0 };
  const db = tmdbCache && tmdbCache.db ? tmdbCache.db : null;
  ensureTvdbCacheTables(db);
  const getColStmt = db ? db.prepare("SELECT payload_json, fetched_at FROM tmdb_collections WHERE col_id = ?") : null;
  const putColStmt = db
    ? db.prepare("INSERT INTO tmdb_collections (col_id, payload_json, fetched_at) VALUES (?, ?, ?) ON CONFLICT(col_id) DO UPDATE SET payload_json=excluded.payload_json, fetched_at=excluded.fetched_at")
    : null;

  const jobs = [];
  for (const [rawCid, col] of tmdbCollections.entries()) {
    const m = /^tmdb_col:(\d+)$/.exec(String(rawCid || ""));
    if (m) jobs.push({ colId: Number(m[1]), col });
  }
  if (!jobs.length) return { checked: 0, added: 0 };

  const missingByCol = [];
  await runPool(jobs, concurrency, async ({ colId, col }) => {
    let payload = null;
    const cached = getColStmt ? getColStmt.get(colId) : null;
    const cacheFresh = cached && (nowMs - Number(cached.fetched_at || 0) < TMDB_COLLECTION_TTL_MS);
    if (cached) {
      try { payload = JSON.parse(cached.payload_json); } catch { payload = null; }
    }
    if ((!payload || !cacheFresh) && tmdbClient) {
      try {
        const fresh = await tmdbClient.get(`collection/${colId}`);
        if (fresh && Array.isArray(fresh.parts)) {
          payload = {
            name: String(fresh.name || "").trim(),
            parts: fresh.parts.map((p) => ({
              id: Number(p && p.id) || 0,
              title: String((p && (p.title || p.original_title)) || "").trim(),
              release_date: (p && p.release_date) || null,
              poster_path: (p && p.poster_path) || null,
              adult: !!(p && p.adult),
            })).filter((p) => p.id > 0),
          };
          if (putColStmt) putColStmt.run(colId, JSON.stringify(payload), nowMs);
        } else if (fresh === null) {
          payload = { name: "", parts: [] };
          if (putColStmt) putColStmt.run(colId, JSON.stringify(payload), nowMs);
        }
      } catch {
        // Keep stale cached payload if available; never cache errors.
      }
    }
    if (!payload || !Array.isArray(payload.parts)) return;
    const missing = [];
    for (const p of payload.parts) {
      if (!p || !(p.id > 0) || p.adult) continue;
      if (recordsByPk && recordsByPk.has(titlePk("movie", p.id))) continue;
      missing.push(p);
    }
    if (missing.length) missingByCol.push({ col, parts: missing });
  });

  const uniqueParts = new Map();
  for (const entry of missingByCol) {
    for (const p of entry.parts) {
      if (!uniqueParts.has(p.id)) uniqueParts.set(p.id, p);
    }
  }
  const partIds = [...uniqueParts.keys()];
  const resolvedParts = new Map();
  await runPool(partIds, concurrency, async (tmdbId) => {
    const p = uniqueParts.get(tmdbId);
    let rawDetail = null;
    const det = tmdbCache ? tmdbCache.getDetail("movie", tmdbId) : null;
    const detFresh = det && det.payload && (!tmdbClient || (nowMs - Number(det.fetchedAt || 0) < STUB_TMDB_TTL_MS));
    if (detFresh) {
      rawDetail = det.payload;
    } else if (tmdbClient) {
      try {
        rawDetail = await tmdbClient.fetchDetail("movie", tmdbId);
        if (rawDetail && tmdbCache) {
          const normTmp = normalizeTmdbDetail("movie", rawDetail);
          tmdbCache.putDetail("movie", tmdbId, normTmp && normTmp.imdbId, rawDetail, nowMs);
          if (normTmp && normTmp.imdbId) {
            tmdbCache.putImdbMap(normTmp.imdbId, "movie", tmdbId, 0, nowMs);
          }
        }
      } catch {
        rawDetail = (det && det.payload) || null;
      }
    } else if (det && det.payload) {
      rawDetail = det.payload;
    }
    const norm = rawDetail ? normalizeTmdbDetail("movie", rawDetail) : null;
    if (!norm || norm.isAdult || !norm.imdbId || !IMDB_RE.test(norm.imdbId)) {
      resolvedParts.set(tmdbId, null);
      return;
    }
    resolvedParts.set(tmdbId, {
      media: "movie",
      tmdbId,
      imdbId: norm.imdbId,
      name: norm.title || p.title || "",
      releaseDate: preferMorePreciseDate(norm.releaseDate, p.release_date),
      posterPath: norm.posterPath || p.poster_path || null,
    });
  });

  let added = 0;
  for (const { col, parts } of missingByCol) {
    if (!Array.isArray(col.extraParts)) col.extraParts = [];
    const existingImdbs = new Set(col.extraParts.map((x) => x && x.imdbId).filter(Boolean));
    for (const p of parts) {
      const resolved = resolvedParts.get(p.id);
      if (!resolved || existingImdbs.has(resolved.imdbId)) continue;
      existingImdbs.add(resolved.imdbId);
      col.extraParts.push(resolved);
      added++;
    }
  }
  return { checked: jobs.length, added };
}
