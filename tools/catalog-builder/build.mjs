// Vera Pre-Pooled Multi-DB Catalog Builder (`tools/catalog-builder/build.mjs`)
//
// Usage:
//   node tools/catalog-builder/build.mjs --mode=full --out=out/catalog --cache=cache/tmdb-cache.sqlite
//   node tools/catalog-builder/build.mjs --mode=daily --prev-db=cache/catalog.sqlite --prev-hashes=cache/latest-hashes.json --out=out/daily
//   node tools/catalog-builder/build.mjs --fixtures=path/to/fixtures --out=out/test

import { DatabaseSync } from "node:sqlite";
import { existsSync, mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { titlePk } from "../catalog-shared/taxonomy.mjs";
import { loadImdbData } from "./sources/imdb.mjs";
import { buildAnimeRollups, fetchAnilistMedia, loadFribbAnimeMap } from "./sources/anime.mjs";
import { loadTvmazeData } from "./sources/tvmaze.mjs";
import { loadWikidataEnrichment } from "./sources/wikidata.mjs";
import {
  DEFAULT_OVERRIDES_PATH,
  buildCanonicalFranchises,
  fetchTmdbCollectionExtraParts,
  loadFranchiseOverrides,
  loadTvdbFranchises,
} from "./sources/tvdb.mjs";
import {
  createTmdbClient,
  normalizeTmdbDetail,
  openTmdbCache,
  seedTmdbCacheFromFixture,
} from "./sources/tmdb.mjs";
import { audienceSig } from "./delta.mjs";
import { assembleCatalogRecord, validateCatalogDb } from "./record-assembler.mjs";
import {
  carryPendingTitles,
  loadPrevHashes,
  stampAndFinalizeRecords,
  MAX_ANIME_STUDIOS,
  writeCatalogSnapshotAndOutputs,
} from "./snapshot-writer.mjs";

export { assembleCatalogRecord, validateCatalogDb };

const HERE = dirname(fileURLToPath(import.meta.url));
export const IMDB_NOT_FOUND_TTL_MS = 14 * 86400000;

export async function resolveCandidateTmdbId({
  cache,
  tmdbClient,
  imdbId,
  media,
  nowMs,
  canHydrate = true,
  notFoundTtlMs = IMDB_NOT_FOUND_TTL_MS,
}) {
  const mapped = cache.getImdbMap(imdbId);
  const notFoundExpired = !!(mapped && mapped.not_found && (nowMs - Number(mapped.checked_at || 0)) >= notFoundTtlMs);
  if (mapped && !notFoundExpired) {
    if (mapped.not_found) return { media, tmdbId: null, failed: false, lookedUp: false };
    return { media: mapped.media || media, tmdbId: mapped.tmdb_id, failed: false, lookedUp: false };
  }
  if (!canHydrate) return { media, tmdbId: null, failed: false, lookedUp: false };
  try {
    const found = await tmdbClient.findByImdb(imdbId, media);
    if (found) {
      cache.putImdbMap(imdbId, found.media, found.tmdbId, 0, nowMs);
      return { media: found.media, tmdbId: found.tmdbId, failed: false, lookedUp: true };
    }
    cache.putImdbMap(imdbId, media, null, 1, nowMs);
    return { media, tmdbId: null, failed: false, lookedUp: true };
  } catch {
    return { media, tmdbId: null, failed: true, lookedUp: true };
  }
}

function parseArgs(argv) {
  const opts = {
    mode: "full",
    out: resolve(HERE, "out"),
    cache: null,
    prevHashes: null,
    prevManifest: null,
    prevDb: null,
    fixtures: null,
    limit: 0,
    maxHydrate: 0,
    movieMinVotes: 300,
    tvMinVotes: 200,
    concurrency: 10,
    minValidTitles: 1,
    minRetainRatio: 0.85,
    allowEmpty: false,
    allowDeletes: null,
    // D1 rows-written budget per run (null = 80k with prior hashes, unlimited for a first seed).
    maxD1Writes: null,
    nowMs: Date.now(),
  };
  for (const arg of argv) {
    if (!arg.startsWith("--")) continue;
    const eq = arg.indexOf("=");
    const k = eq > 0 ? arg.slice(2, eq) : arg.slice(2);
    const v = eq > 0 ? arg.slice(eq + 1) : "true";
    if (k === "mode") opts.mode = v === "daily" ? "daily" : "full";
    else if (k === "out") opts.out = resolve(v);
    else if (k === "cache") opts.cache = resolve(v);
    else if (k === "prev-hashes") opts.prevHashes = resolve(v);
    else if (k === "prev-manifest") opts.prevManifest = resolve(v);
    else if (k === "prev-db") opts.prevDb = resolve(v);
    else if (k === "fixtures") opts.fixtures = resolve(v);
    else if (k === "limit") opts.limit = Math.max(0, Number(v) || 0);
    else if (k === "max-hydrate") opts.maxHydrate = Math.max(0, Number(v) || 0);
    else if (k === "movie-min-votes") opts.movieMinVotes = Math.max(1, Number(v) || 300);
    else if (k === "tv-min-votes") opts.tvMinVotes = Math.max(1, Number(v) || 200);
    else if (k === "concurrency") opts.concurrency = Math.max(1, Math.min(20, Number(v) || 10));
    else if (k === "min-valid-titles") opts.minValidTitles = Math.max(0, Number(v) || 0);
    else if (k === "max-d1-writes") opts.maxD1Writes = Math.max(1000, Number(v) || 80000);
    else if (k === "allow-empty") opts.allowEmpty = v !== "false";
    else if (k === "min-retain-ratio") opts.minRetainRatio = Math.max(0, Math.min(1, Number(v) || 0.85));
  }
  return opts;
}

async function loadFixtureSources(opts, cache) {
  const fx = opts.fixtures;
  let imdbTitles = new Map();
  let episodeCurvesByImdb = new Map();
  let animeRollups = { byTmdb: new Map(), byImdb: new Map(), byMediaImdb: new Map() };
  let tvmaze = { byImdb: new Map(), byTvdb: new Map() };
  let wikidata = { awardsByImdb: new Map(), sourceByImdb: new Map() };
  const tmdbItems = [];

  const fribbPath = join(fx, "fribb.json");
  const alPath = join(fx, "anilist.json");
  let forceImdbIds = new Set();
  if (existsSync(fribbPath) && existsSync(alPath)) {
    const fribb = await loadFribbAnimeMap(fribbPath);
    forceImdbIds = fribb.forceImdbIds;
    const alMedia = await fetchAnilistMedia({ fixturePath: alPath });
    animeRollups = buildAnimeRollups(alMedia, fribb.byAnilistId, fribb.byMalId);
  }
  const ratingsPath = join(fx, "title.ratings.tsv.gz");
  const basicsPath = join(fx, "title.basics.tsv.gz");
  const epPath = join(fx, "title.episode.tsv.gz");
  if (existsSync(ratingsPath) && existsSync(basicsPath)) {
    const imdb = await loadImdbData({
      ratingsSource: ratingsPath,
      basicsSource: basicsPath,
      episodeSource: existsSync(epPath) ? epPath : null,
      movieMinVotes: opts.movieMinVotes,
      tvMinVotes: opts.tvMinVotes,
      forceIncludeIds: forceImdbIds,
    });
    imdbTitles = imdb.titles;
    episodeCurvesByImdb = imdb.episodeCurves;
  }
  const tvmazePath = join(fx, "tvmaze.json");
  if (existsSync(tvmazePath)) tvmaze = await loadTvmazeData({ fixturePath: tvmazePath });
  const wikidataPath = join(fx, "wikidata.json");
  if (existsSync(wikidataPath)) wikidata = await loadWikidataEnrichment({ fixturePath: wikidataPath });
  const tmdbFxPath = join(fx, "tmdb.json");
  if (existsSync(tmdbFxPath)) seedTmdbCacheFromFixture(cache, tmdbFxPath);
  for (const entry of cache.allDetails()) {
    const norm = normalizeTmdbDetail(entry.media, entry.payload);
    if (norm) tmdbItems.push(norm);
  }
  return { imdbTitles, episodeCurvesByImdb, animeRollups, tvmaze, wikidata, tmdbItems, hydrateFailures: 0 };
}

async function loadLiveSources(opts, cache, nowMs) {
  const apiKey = process.env.TMDB_API_KEY || "";
  if (!apiKey) throw new Error("TMDB_API_KEY environment variable is required for live catalog builds");
  const tmdbClient = createTmdbClient(apiKey);

  let imdbTitles = new Map();
  let episodeCurvesByImdb = new Map();
  let animeRollups = { byTmdb: new Map(), byImdb: new Map(), byMediaImdb: new Map() };
  let tvmaze = { byImdb: new Map(), byTvdb: new Map() };
  let wikidata = { awardsByImdb: new Map(), sourceByImdb: new Map() };
  const tmdbItems = [];
  let hydrateFailures = 0;

  if (opts.mode === "daily") {
    const freshList = await tmdbClient.fetchDailyFreshIds();
    const capped = opts.limit > 0 ? freshList.slice(0, opts.limit) : freshList;
    for (const item of capped) {
      const raw = await tmdbClient.fetchDetail(item.media, item.tmdbId).catch(() => null);
      if (!raw) continue;
      const extImdb = (raw.external_ids && raw.external_ids.imdb_id) || raw.imdb_id || null;
      cache.putDetail(item.media, item.tmdbId, extImdb, raw, nowMs);
      if (extImdb) cache.putImdbMap(extImdb, item.media, item.tmdbId, 0, nowMs);
      const norm = normalizeTmdbDetail(item.media, raw);
      if (norm) tmdbItems.push(norm);
    }
    return { imdbTitles, episodeCurvesByImdb, animeRollups, tvmaze, wikidata, tmdbItems, hydrateFailures };
  }

  const fribb = await loadFribbAnimeMap();
  const alMedia = opts.limit > 0
    ? await fetchAnilistMedia({ maxPages: 5 })
    : await fetchAnilistMedia({
      anilistIds: [...fribb.byAnilistId.keys()],
      malIds: [...fribb.byMalId.keys()],
    });
  animeRollups = buildAnimeRollups(alMedia, fribb.byAnilistId, fribb.byMalId);

  const imdb = await loadImdbData({
    movieMinVotes: opts.movieMinVotes,
    tvMinVotes: opts.tvMinVotes,
    forceIncludeIds: fribb.forceImdbIds,
  });
  imdbTitles = imdb.titles;
  episodeCurvesByImdb = imdb.episodeCurves;

  tvmaze = await loadTvmazeData({ maxPages: opts.limit > 0 ? 10 : 350 });
  wikidata = opts.limit > 0
    ? { awardsByImdb: new Map(), sourceByImdb: new Map(), franchisesByQid: new Map() }
    : await loadWikidataEnrichment();

  const [changedMovies, changedTv, dailyFresh] = await Promise.all([
    tmdbClient.fetchChangedIds("movie", 7, 5),
    tmdbClient.fetchChangedIds("tv", 7, 5),
    tmdbClient.fetchDailyFreshIds(),
  ]);

  const candidates = [];
  const seenCand = new Set();
  const pushCand = (media, imdbId, tmdbId, priorityVotes) => {
    const k = tmdbId ? `${media}:tmdb:${tmdbId}` : `${media}:imdb:${imdbId}`;
    if (seenCand.has(k)) return;
    seenCand.add(k);
    candidates.push({ media, imdbId, tmdbId, priorityVotes });
  };

  for (const d of dailyFresh) pushCand(d.media, null, d.tmdbId, 1e9);
  for (const a of animeRollups.byTmdb.values()) {
    pushCand(a.media, a.imdbId, a.tmdbId, (a.alV || 0) * 4);
  }
  for (const t of imdbTitles.values()) {
    const alHit = animeRollups.byMediaImdb
      ? animeRollups.byMediaImdb.get(`${t.media}:${t.imdbId}`)
      : null;
    pushCand(t.media, t.imdbId, alHit ? alHit.tmdbId : null, t.imdbV || 0);
  }
  candidates.sort((a, b) => b.priorityVotes - a.priorityVotes);
  const workList = opts.limit > 0 ? candidates.slice(0, opts.limit) : candidates;

  let hydratedCount = 0;
  let processedCount = 0;
  const maxHydrate = opts.maxHydrate > 0 ? opts.maxHydrate : Infinity;
  const staleCutoff = nowMs - 30 * 86400000;
  const workerCount = Math.max(1, Math.min(20, Number(opts.concurrency) || 10));
  let cursor = 0;

  console.error(`[catalog-builder] candidates=${workList.length} maxHydrate=${Number.isFinite(maxHydrate) ? maxHydrate : "all"} concurrency=${workerCount}`);

  const runWorker = async () => {
    while (true) {
      const idx = cursor++;
      if (idx >= workList.length) break;
      const c = workList[idx];
      let media = c.media;
      let tmdbId = c.tmdbId;
      if (!tmdbId && c.imdbId) {
        const resolved = await resolveCandidateTmdbId({
          cache,
          tmdbClient,
          imdbId: c.imdbId,
          media,
          nowMs,
          canHydrate: hydratedCount < maxHydrate,
        });
        if (resolved.failed) hydrateFailures++;
        if (!resolved.tmdbId) { processedCount++; continue; }
        media = resolved.media;
        tmdbId = resolved.tmdbId;
      }
      if (!tmdbId) { processedCount++; continue; }

      const cached = cache.getDetail(media, tmdbId);
      const needsRefresh = !cached
        || cached.fetchedAt < staleCutoff
        || (media === "movie" && changedMovies.has(tmdbId))
        || (media === "tv" && changedTv.has(tmdbId));

      let raw = cached ? cached.payload : null;
      if (needsRefresh && hydratedCount < maxHydrate) {
        hydratedCount++;
        try {
          const fetched = await tmdbClient.fetchDetail(media, tmdbId);
          if (fetched) {
            raw = fetched;
            const extImdb = (raw.external_ids && raw.external_ids.imdb_id) || raw.imdb_id || c.imdbId || null;
            cache.putDetail(media, tmdbId, extImdb, raw, nowMs);
          }
        } catch {
          hydrateFailures++;
        }
      }
      if (raw) {
        const norm = normalizeTmdbDetail(media, raw);
        if (norm) tmdbItems.push(norm);
      }
      processedCount++;
      if (processedCount % 1000 === 0) {
        console.error(`[catalog-builder] progress ${processedCount}/${workList.length} (hydrated=${hydratedCount}, ready=${tmdbItems.length}, fails=${hydrateFailures})`);
      }
    }
  };

  await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
  console.error(`[catalog-builder] hydration done: ready=${tmdbItems.length} hydrated=${hydratedCount} fails=${hydrateFailures}`);
  return { imdbTitles, episodeCurvesByImdb, animeRollups, tvmaze, wikidata, tmdbItems, hydrateFailures };
}

async function wireFranchises({
  opts,
  cache,
  prevDb,
  prevLookupStmt,
  prevRelsStmt,
  recordsByPk,
  recordsByImdb,
  collections,
  pendingAnimeRelations,
  wikidata,
  nowMs,
}) {
  const existingTvdbSeriesMap = new Map();
  for (const r of recordsByPk.values()) {
    if (r.media === "tv" && r.tvdb_id > 0) existingTvdbSeriesMap.set(r.tvdb_id, r);
  }
  const tvdbFixturePath = opts.fixtures ? join(opts.fixtures, "tvdb-franchises.json") : null;
  const overridesPath = opts.fixtures
    ? (existsSync(join(opts.fixtures, "franchise-overrides.json")) ? join(opts.fixtures, "franchise-overrides.json") : null)
    : DEFAULT_OVERRIDES_PATH;
  const tvdbApiKey = typeof opts.tvdbApiKey === "string"
    ? opts.tvdbApiKey.trim()
    : (opts.fixtures ? "" : (process.env.TVDB_API_KEY || "").trim());
  const prevTvdbFranchiseCount = prevDb
    ? Number(prevDb.prepare("SELECT COUNT(DISTINCT collection_id) AS c FROM titles WHERE collection_id LIKE 'tvdb:%'").get()?.c || 0)
    : 0;
  const prevWdFranchiseCount = prevDb
    ? Number(prevDb.prepare("SELECT COUNT(DISTINCT collection_id) AS c FROM titles WHERE collection_id LIKE 'wd:%'").get()?.c || 0)
    : 0;
  const useTvdbFixture = !opts.tvdbApiKey && tvdbFixturePath && existsSync(tvdbFixturePath);
  const tvdbResult = await loadTvdbFranchises({
    apiKey: tvdbApiKey,
    cacheDb: cache.db,
    fixturePath: useTvdbFixture ? tvdbFixturePath : null,
    fetchFn: opts.tvdbFetchFn || globalThis.fetch,
    existingTvdbSeriesMap,
    concurrency: Math.min(6, opts.concurrency),
    minDelayMs: opts.tvdbFetchFn ? 0 : 35,
    nowMs,
  });
  if (!opts.fixtures && !tvdbApiKey) {
    console.error("[catalog-builder] WARNING: TVDB_API_KEY is not set; TVDB franchise ingestion skipped.");
  }
  const tvdbSharpDrop = !useTvdbFixture && !!tvdbApiKey
    && prevTvdbFranchiseCount >= 10
    && tvdbResult.lists.length < Math.floor(prevTvdbFranchiseCount * 0.5);

  let wdCatalogMatchedCount = 0;
  if (wikidata && wikidata.franchisesByQid instanceof Map) {
    for (const wf of wikidata.franchisesByQid.values()) {
      let hits = 0;
      for (const id of wf.imdbIds || []) {
        if (recordsByImdb.has(id)) hits++;
      }
      if (hits >= 2 && hits <= 45) wdCatalogMatchedCount++;
    }
  }
  const wdSharpDrop = !opts.fixtures && prevWdFranchiseCount >= 10
    && wdCatalogMatchedCount < Math.floor(prevWdFranchiseCount * 0.5);
  const wdFranchiseDegraded = !!(((wikidata && wikidata.franchisesFailed) || wdSharpDrop) && prevWdFranchiseCount > 0);
  const tvdbDegraded = !!(tvdbResult.failed || tvdbSharpDrop || (!opts.fixtures && !tvdbApiKey && prevTvdbFranchiseCount > 0) || wdFranchiseDegraded);

  if (tvdbDegraded) {
    console.error(`[catalog-builder] WARNING: Franchise ingestion degraded (tvdb=${JSON.stringify(tvdbResult.stats)}, wdFranchiseDegraded=${wdFranchiseDegraded}); preserving previous canonical collection_id/relations and keeping existing R2 franchise shards untouched.`);
    if (prevDb) {
      for (const rec of recordsByPk.values()) {
        const prevRow = prevLookupStmt.get(rec.pk) || null;
        if (prevRow && prevRow.collection_id) rec.collection_id = prevRow.collection_id;
        for (const pr of prevRelsStmt.all(rec.pk).filter((x) => x.rel === "collection")) {
          const targetPk = Number(pr.to_pk);
          if (Number.isInteger(targetPk) && targetPk > 0 && !rec.relations.some((x) => x.toPk === targetPk && x.rel === "collection")) {
            rec.relations.push({ toPk: targetPk, rel: "collection", ord: Number(pr.ord) || 0 });
          }
        }
      }
    }
    return {
      franchiseBlobs: new Map(),
      franchiseByTitleBlobs: new Map(),
      unresolvedIds: new Set(),
      allSourcesRead: false,
      tvdbDegraded: true,
      franchiseStats: {
        franchises: 0,
        byTitleEntries: 0,
        stubs: 0,
        tvdbLoaded: 0,
        tvdbFailed: !!tvdbResult.failed,
        tvdbDegraded: true,
        tmdbCollectionExtras: 0,
      },
    };
  }

  const overrides = overridesPath ? loadFranchiseOverrides(overridesPath) : { supplements: [], franchises: [] };
  const tmdbKeyForStubs = opts.fixtures ? "" : (process.env.TMDB_API_KEY || "").trim();
  const stubTmdbClient = tmdbKeyForStubs ? createTmdbClient(tmdbKeyForStubs) : null;
  const tmdbExtras = await fetchTmdbCollectionExtraParts({
    tmdbCollections: collections,
    recordsByPk,
    tmdbClient: stubTmdbClient,
    tmdbCache: cache,
    concurrency: Math.min(6, opts.concurrency),
    nowMs,
  });
  const builtFr = await buildCanonicalFranchises({
    recordsByPk,
    recordsByImdb,
    tmdbCollections: collections,
    tvdbFranchises: tvdbResult.lists,
    pendingAnimeRelations,
    wikidataFranchises: (wikidata && wikidata.franchisesByQid) || new Map(),
    overrides,
    tmdbClient: stubTmdbClient,
    tmdbCache: cache,
    stubConcurrency: Math.min(6, opts.concurrency),
    nowMs,
  });
  return {
    franchiseBlobs: builtFr.franchiseBlobs,
    franchiseByTitleBlobs: builtFr.franchiseByTitleBlobs,
    unresolvedIds: builtFr.unresolvedIds,
    // (only mark AniList-checked when the build had clean TVDB/Wikidata sources too, with zero tolerated TVDB drops)
    allSourcesRead: !!opts.fixtures || (
      !!tvdbApiKey
      && !(tvdbResult.stats && (tvdbResult.stats.failedLists > 0 || tvdbResult.stats.failedEntities > 0))
      && !(wikidata && wikidata.franchisesFailed)
    ),
    tvdbDegraded: false,
    franchiseStats: {
      ...builtFr.stats,
      tvdbFailed: false,
      tvdbDegraded: false,
      tmdbCollectionExtras: tmdbExtras.added,
    },
  };
}

export async function runCatalogBuild(rawOpts = {}) {
  const opts = { ...parseArgs([]), ...rawOpts };
  mkdirSync(opts.out, { recursive: true });
  const nowMs = opts.nowMs || Date.now();
  const catalogVersion = `${opts.mode}-${new Date(nowMs).toISOString().replace(/[:.]/g, "-")}`;

  const cache = openTmdbCache(opts.cache || ":memory:");
  const prevDb = opts.prevDb && existsSync(opts.prevDb) ? new DatabaseSync(opts.prevDb) : null;
  const prevHashes = loadPrevHashes(opts.prevHashes, prevDb);

  try {
    const sources = opts.fixtures
      ? await loadFixtureSources(opts, cache)
      : await loadLiveSources(opts, cache, nowMs);
    const { imdbTitles, episodeCurvesByImdb, animeRollups, tvmaze, wikidata, tmdbItems, hydrateFailures } = sources;

    const uniqueTmdb = new Map();
    for (const norm of tmdbItems) uniqueTmdb.set(`${norm.media}:${norm.tmdbId}`, norm);
    tmdbItems.length = 0;

    const recordsByPk = new Map();
    const recordsByImdb = new Map();
    const collections = new Map();
    const episodeBlobs = new Map();
    const pendingAnimeRelations = [];
    const animeStudiosMap = new Map(); // catalog id -> main studios, main season's first (non-adult anime, full builds)
    const franchiseCheckable = []; // non-adult catalog ids whose AniList relations all have a place in the catalog

    const prevLookupStmt = prevDb ? prevDb.prepare("SELECT * FROM titles WHERE pk = ?") : null;
    const prevTagsStmt = prevDb ? prevDb.prepare("SELECT tag, source, weight FROM title_tags WHERE title_pk = ?") : null;
    const prevRelsStmt = prevDb ? prevDb.prepare("SELECT to_pk, rel, ord FROM title_relations WHERE from_pk = ?") : null;
    const isDaily = opts.mode === "daily";

    const markApplied = (rec, prevRow) => {
      rec._prevEnrich = prevRow
        ? { awards_mask: Number(prevRow.awards_mask) || 0, source_material: prevRow.source_material || null }
        : null;
      rec.prev_audience = prevRow ? audienceSig(prevRow) : null;
      rec.prev_gem_listed = prevRow ? Number(prevRow.gem_score) > 0 : null;
    };

    const maxTolerableFailures = Math.max(5, Math.floor(uniqueTmdb.size * 0.002));
    const isPartialBuild = isDaily || opts.limit > 0 || opts.maxHydrate > 0 || hydrateFailures > maxTolerableFailures;

    for (const norm of uniqueTmdb.values()) {
      const pk = titlePk(norm.media, norm.tmdbId);
      const prevRow = prevLookupStmt ? (prevLookupStmt.get(pk) || null) : null;
      const prevTags = isPartialBuild && prevTagsStmt ? prevTagsStmt.all(pk) : null;
      const prevRelations = isPartialBuild && prevRelsStmt ? prevRelsStmt.all(pk) : null;
      const imdb = norm.imdbId ? imdbTitles.get(norm.imdbId) : null;
      const anime = animeRollups.byTmdb.get(`${norm.media}:${norm.tmdbId}`)
        || (norm.imdbId && animeRollups.byMediaImdb ? animeRollups.byMediaImdb.get(`${norm.media}:${norm.imdbId}`) : null);
      const tvm = (norm.imdbId ? tvmaze.byImdb.get(norm.imdbId) : null)
        || (norm.tvdbId ? tvmaze.byTvdb.get(norm.tvdbId) : null);
      const lookupImdb = norm.imdbId || (imdb && imdb.imdbId) || (anime && anime.imdbId) || null;
      const wdAwards = lookupImdb ? (wikidata.awardsByImdb.get(lookupImdb) || null) : null;
      const wdSource = lookupImdb ? (wikidata.sourceByImdb.get(lookupImdb) || null) : null;

      const { rec, collection } = assembleCatalogRecord({
        tmdb: norm,
        imdb,
        anime,
        tvmaze: tvm,
        wdAwards,
        wdSource,
        prevRow,
        prevTags,
        prevRelations,
        isDaily: isPartialBuild,
        nowMs,
      });

      markApplied(rec, prevRow);
      recordsByPk.set(rec.pk, rec);
      if (rec.imdb_id) recordsByImdb.set(rec.imdb_id, rec);

      if (!isPartialBuild && collection && collection.id) {
        if (!collections.has(collection.id)) collections.set(collection.id, { name: collection.name, items: [] });
        collections.get(collection.id).items.push(rec);
      }
      if (!isPartialBuild && rec.media === "tv" && rec.imdb_id && episodeCurvesByImdb.has(rec.imdb_id)) {
        episodeBlobs.set(rec.id, episodeCurvesByImdb.get(rec.imdb_id));
      }

      if (!isPartialBuild && anime && Number(rec.is_adult) === 0 && Array.isArray(anime.studios) && anime.studios.length) {
        animeStudiosMap.set(rec.id, anime.studios.slice(0, MAX_ANIME_STUDIOS));
      }

      // Only non-adult anime with AniList data and zero unresolved AniList relations (including PARENT/crossovers)
      // are eligible for `franchiseChecked` (which gates skipping live AniList only; live TVDB still runs).
      if (!isPartialBuild && Number(rec.is_adult) === 0 && Number(rec.is_anime) === 1 && anime && !anime.hasUnresolvedAnimeRelation) {
        franchiseCheckable.push(rec.id);
      }

      const d1AnimeRels = anime && Array.isArray(anime.relations) ? anime.relations : [];
      const frAnimeRels = anime && Array.isArray(anime.franchiseRelations) ? anime.franchiseRelations : d1AnimeRels;
      const parentAnimeRels = anime && Array.isArray(anime.parentRelations) ? anime.parentRelations : [];
      if (!isPartialBuild && (d1AnimeRels.length || frAnimeRels.length || parentAnimeRels.length)) {
        pendingAnimeRelations.push({
          fromPk: rec.pk,
          relations: d1AnimeRels,
          franchiseRelations: frAnimeRels,
          parentRelations: parentAnimeRels,
        });
      }
    }
    uniqueTmdb.clear();

    const carriedPending = carryPendingTitles({
      prevDb,
      prevLookupStmt,
      recordsByPk,
      recordsByImdb,
      isPartialBuild,
      isDaily,
      markApplied,
    });

    let franchiseBlobs = new Map();
    let franchiseByTitleBlobs = new Map();
    let franchiseStats = { franchises: 0, byTitleEntries: 0, stubs: 0, tvdbLoaded: 0, tvdbFailed: false, tvdbDegraded: false, tmdbCollectionExtras: 0 };
    let tvdbDegraded = false;
    let franchiseCheckedIds = null;
    if (!isPartialBuild) {
      let unresolvedIds, allSourcesRead;
      ({ franchiseBlobs, franchiseByTitleBlobs, franchiseStats, tvdbDegraded, unresolvedIds, allSourcesRead } = await wireFranchises({
        opts,
        cache,
        prevDb,
        prevLookupStmt,
        prevRelsStmt,
        recordsByPk,
        recordsByImdb,
        collections,
        pendingAnimeRelations,
        wikidata,
        nowMs,
      }));
      if (allSourcesRead) {
        franchiseCheckedIds = franchiseCheckable.filter((id) => !unresolvedIds.has(id));
        console.log(`[catalog-builder] franchise-checked: ${franchiseCheckedIds.length} anime ids`);
      } else {
        console.log("[catalog-builder] franchise-checked: withheld (incomplete TVDB/Wikidata sources)");
      }
    }

    for (const entry of pendingAnimeRelations) {
      const fromRec = recordsByPk.get(entry.fromPk);
      if (!fromRec) continue;
      let ord = fromRec.relations.length;
      for (const rel of entry.relations) {
        let target = null;
        if (rel.targetTmdbId) target = recordsByPk.get(titlePk(rel.targetMedia, rel.targetTmdbId));
        if (!target && rel.targetImdbId) target = recordsByImdb.get(rel.targetImdbId);
        if (!target || target.pk === fromRec.pk) continue;
        if (!fromRec.relations.some((x) => x.toPk === target.pk && x.rel === rel.rel)) {
          fromRec.relations.push({ toPk: target.pk, rel: rel.rel, ord: ord++ });
        }
      }
    }

    const records = stampAndFinalizeRecords({ recordsByPk, prevDb, prevLookupStmt, prevRelsStmt });

    if (opts.allowDeletes === true && isPartialBuild) {
      throw new Error("Refusing allowDeletes=true on a partial build");
    }
    const allowDeletes = opts.allowDeletes !== null ? !!opts.allowDeletes : !isPartialBuild;
    const isCompleteFull = !isPartialBuild && allowDeletes;

    return writeCatalogSnapshotAndOutputs({
      opts,
      records,
      recordsByPk,
      prevDb,
      prevHashes,
      isCompleteFull,
      allowDeletes,
      catalogVersion,
      nowMs,
      tvdbDegraded,
      episodeBlobs,
      franchiseBlobs,
      franchiseByTitleBlobs,
      animeStudiosMap,
      franchiseCheckedIds,
      hydrateFailures,
      carriedPending,
      franchiseStats,
    });
  } finally {
    cache.close();
    if (prevDb) prevDb.close();
  }
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const opts = parseArgs(process.argv.slice(2));
  runCatalogBuild(opts)
    .then((summary) => {
      console.log(JSON.stringify(summary, null, 2));
    })
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
