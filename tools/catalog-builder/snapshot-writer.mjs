// Pending-title carryover, record hash stamping, SQLite snapshot assembly, delta SQL & R2 shard emission.

import { DatabaseSync } from "node:sqlite";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { NEIGHBOR_SHARD_BITS, SCHEMA_VERSION } from "../catalog-shared/taxonomy.mjs";
import { buildNeighborGraph } from "./neighbors.mjs";
import { assertFewEmptiedShards, gemFollowUpChanged, generateDeltaSql, stampRecordHashes, writeShardedBlobs } from "./delta.mjs";
import { validateCatalogDb } from "./record-assembler.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const SCHEMA_PATH = resolve(HERE, "../catalog-worker/schema.sql");

/** Side file in the R2 directory that `static-assets.mjs` reads `mainStudios` from. */
export const ANIME_STUDIOS_FILE = "anime-studios.json";
export const MAX_ANIME_STUDIOS = 6;
/** Side file with non-adult anime catalog ids whose AniList relations had zero unresolved edges: `static-assets.mjs` marks them `franchiseChecked`. */
export const FRANCHISE_CHECKED_FILE = "franchise-checked.json";

export function writeFranchiseChecked(r2Dir, checkedIds) {
  writeFileSync(join(r2Dir, FRANCHISE_CHECKED_FILE), JSON.stringify([...new Set(checkedIds)].sort()));
}

// Titles deferred over the D1 write budget live in snapshot-only `pending_titles` (never in D1).
const PENDING_TABLE_SQL = "CREATE TABLE IF NOT EXISTS pending_titles (pk INTEGER PRIMARY KEY, record TEXT NOT NULL);";
const CORE_TABLES = ["meta", "titles", "title_tags", "title_people", "title_relations"];

function hasTable(db, name) {
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name);
}

function copyTable(fromDb, toDb, name) {
  const rows = fromDb.prepare(`SELECT * FROM ${name}`).all();
  if (!rows.length) return;
  const cols = Object.keys(rows[0]);
  const stmt = toDb.prepare(`INSERT INTO ${name} (${cols.join(",")}) VALUES (${cols.map(() => "?").join(",")})`);
  for (const row of rows) stmt.run(...cols.map((c) => row[c]));
}

function copyCoreTables(fromDb, toDb) {
  toDb.exec("BEGIN");
  try {
    for (const name of CORE_TABLES) copyTable(fromDb, toDb, name);
    toDb.exec("COMMIT");
  } catch (err) {
    try { toDb.exec("ROLLBACK"); } catch { /* already rolled back */ }
    toDb.close();
    throw err;
  }
}

function copyRowsWhere(fromDb, toDb, table, col, value) {
  const rows = fromDb.prepare(`SELECT * FROM ${table} WHERE ${col} = ?`).all(value);
  if (!rows.length) return;
  const cols = Object.keys(rows[0]);
  const stmt = toDb.prepare(`INSERT INTO ${table} (${cols.join(",")}) VALUES (${cols.map(() => "?").join(",")})`);
  for (const row of rows) stmt.run(...cols.map((c) => row[c]));
}

/** Counts child rows D1 holds for a title (mirrored by `prevDb`) to estimate replace/delete write cost. */
function childRowCounter(db) {
  const title = db.prepare("SELECT 1 FROM titles WHERE pk = ?");
  const count = (sql) => { const st = db.prepare(sql); return (pk) => Number(st.get(pk).c) || 0; };
  const tags = count("SELECT COUNT(*) AS c FROM title_tags WHERE title_pk = ?");
  const people = count("SELECT COUNT(*) AS c FROM title_people WHERE title_pk = ?");
  const relations = count("SELECT COUNT(*) AS c FROM title_relations WHERE from_pk = ?");
  const inRelations = count("SELECT COUNT(*) AS c FROM title_relations WHERE to_pk = ?");
  return (pk) => (title.get(pk)
    ? { tags: tags(pk), people: people(pk), relations: relations(pk), inRelations: inRelations(pk) }
    : null);
}

export function loadPrevHashes(prevHashesPath, prevDb) {
  if (prevHashesPath && existsSync(prevHashesPath)) {
    return JSON.parse(readFileSync(prevHashesPath, "utf8"));
  }
  if (!prevDb) return null;
  const rows = prevDb.prepare("SELECT pk, meta_hash, score_hash FROM titles").all();
  if (!rows.length) return null;
  return {
    version: "reconstructed-from-prev-db",
    titles: Object.fromEntries(rows.map((r) => [String(r.pk), { m: r.meta_hash, s: r.score_hash }])),
  };
}

/**
 * Carries over titles deferred by earlier budget-capped runs from `prevDb.pending_titles`.
 * Daily runs apply the richer stored record; partial full runs keep freshly rebuilt records.
 */
export function carryPendingTitles({ prevDb, prevLookupStmt, recordsByPk, recordsByImdb, isPartialBuild, isDaily, markApplied }) {
  if (!isPartialBuild || !prevDb || !hasTable(prevDb, "pending_titles")) return 0;
  let carriedPending = 0;
  for (const { pk, record } of prevDb.prepare("SELECT pk, record FROM pending_titles ORDER BY pk").all()) {
    if (recordsByPk.has(pk) && !isDaily) continue;
    const rec = JSON.parse(record);
    markApplied(rec, prevLookupStmt.get(pk) || null);
    recordsByPk.set(pk, rec);
    if (rec.imdb_id) recordsByImdb.set(rec.imdb_id, rec);
    carriedPending++;
  }
  return carriedPending;
}

/**
 * Sorts each record's relations, flags follow-up changes affecting listed Hidden Gems, and stamps two-hash signatures.
 */
export function stampAndFinalizeRecords({ recordsByPk, prevDb, prevLookupStmt, prevRelsStmt }) {
  const records = [...recordsByPk.values()].sort((a, b) => a.pk - b.pk);
  const prevGemStmt = prevDb ? prevDb.prepare("SELECT gem_score FROM titles WHERE pk = ?") : null;
  const prevColGemStmt = prevDb
    ? prevDb.prepare("SELECT 1 AS x FROM titles WHERE collection_id = ? AND pk != ? AND gem_score > 0 LIMIT 1")
    : null;
  const newGem = (r) => !!r && Number(r.gem_score) > 0;
  const newGemByCollection = new Map();
  for (const r of records) {
    if (r.collection_id === null || r.collection_id === undefined || !newGem(r)) continue;
    const cid = String(r.collection_id);
    if (!newGemByCollection.has(cid)) newGemByCollection.set(cid, []);
    newGemByCollection.get(cid).push(r.pk);
  }
  const isListed = (pk) => {
    if (newGem(recordsByPk.get(pk))) return true;
    const row = prevGemStmt.get(pk);
    return !!row && Number(row.gem_score) > 0;
  };
  const collectionListed = (cid, pk) => (newGemByCollection.get(String(cid)) || []).some((p) => p !== pk)
    || !!prevColGemStmt.get(String(cid), pk);

  for (const r of records) {
    r.relations.sort((a, b) => (a.toPk - b.toPk) || (a.rel < b.rel ? -1 : 1));
    if (prevDb) {
      const prevRow = prevLookupStmt.get(r.pk) || null;
      const prev = prevRow
        ? { collection_id: prevRow.collection_id, release_date: prevRow.release_date, relations: prevRelsStmt.all(r.pk) }
        : null;
      r.gem_follow_up_change = gemFollowUpChanged(r, prev, isListed, collectionListed);
    }
    stampRecordHashes(r, r._prevEnrich);
    delete r._prevEnrich;
  }
  return records;
}

/**
 * Emits D1 delta SQL, local SQLite snapshot (with `pending_titles` parity), R2 shards, and build summary.
 */
export function writeCatalogSnapshotAndOutputs({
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
  animeStudiosMap = new Map(),
  franchiseCheckedIds = null, // (null: this build can't tell)
  hydrateFailures,
  carriedPending,
  franchiseStats,
}) {
  const schemaSql = readFileSync(SCHEMA_PATH, "utf8");
  const delta = generateDeltaSql({
    records,
    prevHashes,
    mode: opts.mode,
    allowDeletes,
    minRetainRatio: opts.minRetainRatio,
    maxRowsWritten: opts.maxD1Writes || (prevHashes ? 80000 : Infinity),
    prevChildRows: prevDb ? childRowCounter(prevDb) : null,
    catalogVersion,
    builtAt: nowMs,
    schemaVersion: SCHEMA_VERSION,
  });

  const outDbPath = join(opts.out, "catalog.sqlite");
  const outDb = new DatabaseSync(outDbPath);
  outDb.exec(schemaSql);
  outDb.exec(PENDING_TABLE_SQL);
  outDb.exec("DELETE FROM title_tags; DELETE FROM title_people; DELETE FROM title_relations; DELETE FROM titles; DELETE FROM meta; DELETE FROM pending_titles;");

  let snapshotStatements = delta.statements;
  if (!isCompleteFull && prevDb) {
    copyCoreTables(prevDb, outDb);
  } else if (isCompleteFull && prevHashes) {
    const fullSnap = generateDeltaSql({
      records,
      prevHashes: null,
      mode: "full",
      allowDeletes: false,
      catalogVersion,
      builtAt: nowMs,
      schemaVersion: SCHEMA_VERSION,
    });
    snapshotStatements = fullSnap.statements;
  }

  outDb.exec("BEGIN");
  try {
    for (const stmt of snapshotStatements) outDb.exec(stmt);
    // Keep snapshot identical to D1: restore deferred titles to their prior D1 rows and queue target records.
    if (isCompleteFull) {
      for (const pk of delta.deferredPks) {
        outDb.prepare("DELETE FROM title_tags WHERE title_pk = ?").run(pk);
        outDb.prepare("DELETE FROM title_people WHERE title_pk = ?").run(pk);
        outDb.prepare("DELETE FROM title_relations WHERE from_pk = ?").run(pk);
        outDb.prepare("DELETE FROM titles WHERE pk = ?").run(pk);
        if (prevDb) {
          copyRowsWhere(prevDb, outDb, "titles", "pk", pk);
          copyRowsWhere(prevDb, outDb, "title_tags", "title_pk", pk);
          copyRowsWhere(prevDb, outDb, "title_people", "title_pk", pk);
          copyRowsWhere(prevDb, outDb, "title_relations", "from_pk", pk);
        }
      }
    }
    const putPending = outDb.prepare("INSERT INTO pending_titles (pk, record) VALUES (?, ?)");
    for (const pk of delta.deferredPks) {
      const { prev_audience: _a, prev_gem_listed: _g, gem_follow_up_change: _f, meta_hash_prev_enrich: _m, ...stored } =
        recordsByPk.get(pk);
      putPending.run(pk, JSON.stringify(stored));
    }
    outDb.exec("COMMIT");
  } catch (err) {
    outDb.exec("ROLLBACK");
    outDb.close();
    throw err;
  }

  // Verify delta replay against a copy of `prevDb` before emitting deployable files.
  if (opts.mode === "full" && prevDb && prevHashes) {
    const verifyDb = new DatabaseSync(":memory:");
    verifyDb.exec(schemaSql);
    copyCoreTables(prevDb, verifyDb);
    verifyDb.exec("BEGIN");
    try {
      for (const stmt of delta.statements) verifyDb.exec(stmt);
      verifyDb.exec("COMMIT");
    } catch (err) {
      try { verifyDb.exec("ROLLBACK"); } catch { /* already rolled back */ }
      verifyDb.close();
      throw err;
    }
    validateCatalogDb(verifyDb, { minValidTitles: opts.minValidTitles });
    verifyDb.close();
  }

  let validation;
  try {
    validation = validateCatalogDb(outDb, { minValidTitles: opts.minValidTitles });
  } finally {
    outDb.close();
  }

  const deltaDir = join(opts.out, "delta");
  mkdirSync(deltaDir, { recursive: true });
  const chunkFiles = [];
  delta.chunks.forEach((sql, idx) => {
    const name = `delta-${String(idx + 1).padStart(3, "0")}.sql`;
    const p = join(deltaDir, name);
    writeFileSync(p, sql);
    chunkFiles.push(p);
  });

  // Write 1024-way sharded R2 blobs only on complete full runs.
  const r2Dir = join(opts.out, "r2");
  mkdirSync(r2Dir, { recursive: true });
  const prevR2Manifest = opts.prevManifest && existsSync(opts.prevManifest)
    ? JSON.parse(readFileSync(opts.prevManifest, "utf8"))
    : {};
  let epShards = { shardCount: 0, maxBytes: 0, manifest: {} };
  let frShards = { shardCount: 0, maxBytes: 0, manifest: {} };
  let frByTitleShards = { shardCount: 0, maxBytes: 0, manifest: {} };
  let nbShards = { shardCount: 0, maxBytes: 0, manifest: {} };
  let r2Manifest;
  if (isCompleteFull) {
    epShards = writeShardedBlobs(r2Dir, "episodes", episodeBlobs);
    if (!tvdbDegraded) {
      frShards = writeShardedBlobs(r2Dir, "franchises", franchiseBlobs);
      frByTitleShards = writeShardedBlobs(r2Dir, "franchise-by-title", franchiseByTitleBlobs);
    } else {
      // Preserve prior franchise shard hashes on degraded runs so deploy-r2 and future runs keep old R2 shards intact.
      for (const [rel, hash] of Object.entries(prevR2Manifest)) {
        if (rel.startsWith("franchises/")) frShards.manifest[rel] = hash;
        else if (rel.startsWith("franchise-by-title/")) frByTitleShards.manifest[rel] = hash;
      }
    }
    const tNb0 = Date.now();
    const neighborBlobs = buildNeighborGraph(records);
    nbShards = writeShardedBlobs(r2Dir, "neighbors", neighborBlobs, { bits: NEIGHBOR_SHARD_BITS });
    console.error(`[catalog-builder] neighbor graph built: ${neighborBlobs.size} titles in ${((Date.now() - tNb0) / 1000).toFixed(1)}s (${nbShards.shardCount} shards, max ${nbShards.maxBytes} B)`);
    r2Manifest = { ...epShards.manifest, ...frShards.manifest, ...frByTitleShards.manifest, ...nbShards.manifest };
    if (!opts.allowEmpty) assertFewEmptiedShards(prevR2Manifest, r2Manifest);
    // Not in `r2Manifest` on purpose: `deploy-r2` skips it, and it travels to `static-assets` in the directory's tarball.
    if (animeStudiosMap.size > 0) {
      const sorted = [...animeStudiosMap].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
      writeFileSync(join(r2Dir, ANIME_STUDIOS_FILE), JSON.stringify(Object.fromEntries(sorted)));
    }
    if (franchiseCheckedIds && !tvdbDegraded) {
      writeFranchiseChecked(r2Dir, franchiseCheckedIds);
    } else {
      // Remove any stale file in a reused local `--out` directory when checked IDs are withheld.
      rmSync(join(r2Dir, FRANCHISE_CHECKED_FILE), { force: true });
    }
  } else {
    r2Manifest = { ...prevR2Manifest };
  }
  writeFileSync(join(opts.out, "r2-manifest.json"), JSON.stringify(r2Manifest, null, 2));
  writeFileSync(join(opts.out, "latest-hashes.json"), JSON.stringify(delta.nextHashes));

  const summary = {
    catalogVersion,
    mode: opts.mode,
    r2Updated: isCompleteFull,
    hydrateFailures,
    validation,
    deltaStats: { ...delta.stats, carriedPending },
    franchiseStats,
    chunkFiles,
    r2: {
      episodeShards: epShards.shardCount,
      episodeMaxBytes: epShards.maxBytes,
      franchiseShards: frShards.shardCount,
      franchiseMaxBytes: frShards.maxBytes,
      franchiseByTitleShards: frByTitleShards.shardCount,
      franchiseByTitleMaxBytes: frByTitleShards.maxBytes,
      neighborShards: nbShards.shardCount,
      neighborMaxBytes: nbShards.maxBytes,
    },
    outDbPath,
  };
  writeFileSync(join(opts.out, "summary.json"), JSON.stringify(summary, null, 2));
  return summary;
}
