// Two-hash delta SQL generator (D1-safe: zero BEGIN/COMMIT, <48 KB statements, ON CONFLICT DO UPDATE)
// + 1024-way R2 shard writer with shard-size assertions and content-hash manifest.

import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { shardOf } from "../catalog-shared/taxonomy.mjs";
import { quantizeScore } from "../catalog-shared/scoring.mjs";

const MAX_STMT_BYTES = 46 * 1024; // comfortably under D1's 100 KB per-statement cap
const MAX_FILE_BYTES = 2 * 1024 * 1024; // clean 2 MB chunks for `wrangler d1 execute --file`
export const MAX_SHARD_BYTES = 128 * 1024; // keeps Workers Free JSON.parse well under 10 ms CPU

function sha12(obj) {
  return createHash("sha256").update(JSON.stringify(obj)).digest("hex").slice(0, 16);
}

/**
 * Computes separate `metaHash` (text/tags/people/relations/kids/release — rarely changes)
 * and `scoreHash` (quantized scores with Δ>=3 hysteresis + raw ratings — score-only updates
 * touch ZERO child tables and ZERO FTS5 triggers).
 */
/** Layer 2 enrichment columns: updated in place by a column-only UPDATE (no child rows, no FTS). */
export const ENRICH_COLS = ["awards_mask", "source_material"];

export function computeTitleHashes(rec) {
  const metaInput = {
    id: rec.id,
    imdb_id: rec.imdb_id,
    anilist_id: rec.anilist_id,
    tvdb_id: rec.tvdb_id,
    tvmaze_id: rec.tvmaze_id,
    mal_id: rec.mal_id,
    title: rec.title,
    orig_title: rec.orig_title,
    year: rec.year,
    decade: rec.decade,
    release_date: rec.release_date,
    digital_date: rec.digital_date,
    theatrical_confirmed: rec.theatrical_confirmed,
    runtime: rec.runtime,
    lang: rec.lang,
    country: rec.country,
    poster_path: rec.poster_path,
    backdrop_path: rec.backdrop_path,
    overview: rec.overview,
    cert: rec.cert,
    age_rating: rec.age_rating,
    unrated_kids_safe: rec.unrated_kids_safe,
    kids_safe: rec.kids_safe,
    kids_blocked: rec.kids_blocked,
    is_anime: rec.is_anime,
    is_adult: rec.is_adult,
    genre_mask: rec.genre_mask,
    subgenre_lo: rec.subgenre_lo,
    subgenre_hi: rec.subgenre_hi,
    awards_mask: rec.awards_mask,
    source_material: rec.source_material,
    genre_ids: rec.genre_ids,
    kw_ids: rec.kw_ids,
    status: rec.status,
    seasons: rec.seasons,
    episodes: rec.episodes,
    total_runtime: rec.total_runtime,
    collection_id: rec.collection_id,
    net: rec.net,
    net_id: rec.net_id,
    tags_text: rec.tags_text,
    creators_json: rec.creators_json,
    tags: rec.tags,
    people: rec.people,
    relations: rec.relations,
  };
  // `metaHash` keeps its Layer 1 input byte-for-byte (saved hashes stay comparable);
  // `coreHash` is the same input without the enrichment columns.
  const metaHash = sha12(metaInput);
  const coreInput = { ...metaInput };
  for (const c of ENRICH_COLS) delete coreInput[c];
  const coreHash = sha12(coreInput);

  const scoreHash = sha12({
    score: quantizeScore(rec.score, 3),
    score_conf: quantizeScore(rec.score_conf, 5),
    source_count: rec.source_count,
    pop: quantizeScore(rec.pop, 5),
    // (listed or not is never hidden by the step: 1-2 would round to 0, so a title leaving the Hidden gems list
    // with gem 1 or 2 left would keep its old hash and its row; a listed gem hashes as 3 at least)
    gem_score: Number(rec.gem_score) > 0 ? Math.max(3, quantizeScore(rec.gem_score, 3)) : 0,
    imdb_r: rec.imdb_r,
    tmdb_r: rec.tmdb_r,
    al_r: rec.al_r,
    tvmaze_r: rec.tvmaze_r,
    rt_critic: rec.rt_critic,
    rt_audience: rec.rt_audience,
    metacritic: rec.metacritic,
    ep_avg: rec.ep_avg,
    ep_consistency: rec.ep_consistency,
    ep_trend: rec.ep_trend,
  });

  return { metaHash, scoreHash, coreHash };
}

/**
 * Stamps `meta_hash`, `score_hash`, `core_hash` and, when the applied row's enrichment values are known,
 * `meta_hash_prev_enrich` (the meta hash this title would have had with them) onto a finished record.
 */
export function stampRecordHashes(rec, prevEnrich = null) {
  const { metaHash, scoreHash, coreHash } = computeTitleHashes(rec);
  rec.meta_hash = metaHash;
  rec.score_hash = scoreHash;
  rec.core_hash = coreHash;
  rec.meta_hash_prev_enrich = prevEnrich ? computeTitleHashes({ ...rec, ...prevEnrich }).metaHash : null;
  return rec;
}

/** The columns the Worker's adult/kids/maxAge filters read: a change here is an audience change. */
export const AUDIENCE_COLS = ["is_adult", "kids_safe", "kids_blocked", "unrated_kids_safe", "age_rating"];

export function audienceSig(row) {
  return JSON.stringify(AUDIENCE_COLS.map((c) => (row[c] === undefined || row[c] === null ? null : Number(row[c]))));
}

/** True when the applied row (`rec.prev_audience`, stamped by the builder) admits a different audience. */
export function audienceChanged(rec) {
  return typeof rec.prev_audience === "string" && rec.prev_audience !== audienceSig(rec);
}

/**
 * True when D1's row (`rec.prev_gem_listed`, stamped by the builder) is a Hidden gem candidate and this build's
 * record no longer is: a deferred row would keep listing it under the old gem rule while a backlog drains.
 */
export function gemDropped(rec) {
  return rec.prev_gem_listed === true && !(Number(rec.gem_score) > 0);
}

/** The relations the Worker's gem follow-up rule reads (`GEM_NOT_FOLLOW_UP_SQL`). */
const FOLLOW_UP_RELS = new Set(["prequel", "sequel", "side_story", "spin_off", "collection"]);
/** Relations that make their target a follow-up (the incoming half of the rule). */
const FOLLOW_UP_TARGET_RELS = new Set(["sequel", "side_story", "spin_off"]);
const followUpKeys = (rels, toKey) => new Set((rels || []).filter((r) => FOLLOW_UP_RELS.has(r.rel))
  .map((r) => `${r.rel}:${Number(r[toKey])}`));
const textOrNull = (v) => (v === null || v === undefined || v === "" ? null : String(v));

/**
 * True when this record changes what the Worker's gem follow-up rule reads (its follow-up relations, its
 * collection, or its release date inside a collection) in a way that can take a gem D1 lists off the list: the
 * record itself is listed, a new sequel/side story/spin-off target is listed, or a title in its collection is.
 * Deferring it would keep that follow-up listed while a backlog drains. `prev` is D1's row
 * (`{ collection_id, release_date, relations: [{ to_pk, rel }] }`, null for a new title); `isListed(pk)` and
 * `collectionListed(collectionId, exceptPk)` read D1's `gem_score > 0`.
 */
export function gemFollowUpChanged(rec, prev, isListed, collectionListed) {
  const now = followUpKeys(rec.relations, "toPk");
  const before = followUpKeys(prev ? prev.relations : [], "to_pk");
  const added = [...now].filter((k) => !before.has(k));
  const relChanged = added.length > 0 || [...before].some((k) => !now.has(k));
  const cid = textOrNull(rec.collection_id);
  const colChanged = cid !== textOrNull(prev ? prev.collection_id : null);
  const dateChanged = cid !== null && textOrNull(rec.release_date) !== textOrNull(prev ? prev.release_date : null);
  if (!relChanged && !colChanged && !dateChanged) return false;
  if (rec.prev_gem_listed === true) return true;
  for (const k of added) {
    const [rel, to] = k.split(":");
    if (FOLLOW_UP_TARGET_RELS.has(rel) && isListed(Number(to))) return true;
  }
  return cid !== null && (colChanged || dateChanged) && collectionListed(cid, rec.pk);
}

/**
 * Changes the D1 write budget never defers: audience changes, gem drops, and follow-up changes that can
 * de-list a gem (`rec.gem_follow_up_change`, stamped by the builder with `gemFollowUpChanged`).
 */
export function mustApply(rec) {
  return audienceChanged(rec) || gemDropped(rec) || rec.gem_follow_up_change === true;
}

/**
 * D1 `rows_written` per row, from schema.sql.
 *   column update (measured on the live D1, 2026-12-11): 1 for the row plus 1 for each index whose columns
 *     the SET names and that holds the row, whether the value moved or not. The SET names score, gem_score,
 *     pop, ep_avg, ep_consistency and awards_mask: 8 plain indexes (the 2 rated indexes since REV 173), kids_score + kids_all_score (kids_safe = 1),
 *     anime_score (is_anime = 1) and the two tv_ep indexes (media = 'tv'), so 9..14 by the row D1 holds (7..12 measured before the rated indexes).
 *     Two drain chunks matched this to the row (45,651 and 6,604 rows written). The budget charges 14 for
 *     every column update: after a partly applied run, D1's row can sit in partial indexes the record and
 *     the saved hashes don't show, so the record can't tell which ones.
 *   meta upsert: 1 (measured).
 *   Full writes, deletes and child rows stay worst case, because one measured chunk can't separate them:
 *     titles: 18 indexes + UNIQUE(media, tmdb_id); an upsert rewrites all 19, and the FTS5 triggers delete
 *     and re-insert the document (docsize row plus segment/index rows, budgeted at 16).
 *     title_tags / title_relations: row + PK index + 1 index; title_people: row + PK index + 2 indexes.
 *     A full run's mixed chunk wrote 3,098 rows for these where this budgets about 5,700.
 */
export const D1_ROW_COST = {
  titleWrite: 1 + 19 * 2 + 16,
  titleDelete: 1 + 19 + 16,
  titleColumn: 1 + 13,
  tag: 3,
  person: 4,
  relation: 3,
  meta: 1,
};
// A deleted title whose child rows are unknown (no previous snapshot): assume a large title.
const DELETE_CHILDREN_FALLBACK = { tags: 40, people: 15, relations: 20, inRelations: 20 };
const META_ROWS = ["schema_version", "catalog_version", "built_at", "title_count"];

export function sqlLit(v) {
  if (v === null || v === undefined) return "NULL";
  if (typeof v === "number") return Number.isFinite(v) ? String(v) : "NULL";
  if (typeof v === "boolean") return v ? "1" : "0";
  return `'${String(v).replace(/'/g, "''")}'`;
}

const TITLE_COLS = [
  "pk", "id", "media", "tmdb_id", "imdb_id", "anilist_id", "tvdb_id", "tvmaze_id", "mal_id",
  "title", "orig_title", "year", "decade", "release_date", "digital_date", "theatrical_confirmed",
  "runtime", "lang", "country", "poster_path", "backdrop_path", "overview",
  "cert", "age_rating", "unrated_kids_safe", "kids_safe", "kids_blocked", "is_anime", "is_adult",
  "genre_mask", "subgenre_lo", "subgenre_hi", "awards_mask", "source_material",
  "genre_ids", "kw_ids",
  "imdb_r", "imdb_v", "tmdb_r", "tmdb_v", "al_r", "al_v", "tvmaze_r", "rt_critic", "rt_audience", "metacritic",
  "score", "score_conf", "source_count", "pop", "gem_score",
  "status", "seasons", "episodes", "total_runtime", "ep_avg", "ep_consistency", "ep_trend",
  "collection_id", "net", "net_id", "tags_text", "creators_json",
  "meta_hash", "score_hash", "updated_at",
];

const TITLE_UPDATE_CLAUSE = TITLE_COLS.filter((c) => c !== "pk")
  .map((c) => `${c}=excluded.${c}`)
  .join(", ");

function packBatchedInserts(prefix, valueTuples, suffix = "") {
  const stmts = [];
  let cur = "";
  const baseBytes = Buffer.byteLength(prefix + suffix + ";\n", "utf8");
  for (const tup of valueTuples) {
    const addBytes = Buffer.byteLength((cur ? "," : "") + tup, "utf8");
    if (cur && baseBytes + Buffer.byteLength(cur, "utf8") + addBytes > MAX_STMT_BYTES) {
      stmts.push(`${prefix}${cur}${suffix};`);
      cur = tup;
    } else {
      cur = cur ? `${cur},${tup}` : tup;
    }
  }
  if (cur) stmts.push(`${prefix}${cur}${suffix};`);
  return stmts;
}

/**
 * Diffs new `records` against `prevHashes` (`{ titles: { "<pk>": { m, s } } }`) and emits:
 *   - D1-safe SQL statements (zero BEGIN/COMMIT, <48 KB per statement)
 *   - Next `hashes` map (to persist to R2 ONLY after D1 apply succeeds)
 *   - Stats (`fullUpserts`, `scoreOnlyUpdates`, `deletes`, `unchanged`, `estimatedRowsWritten`)
 */
export function generateDeltaSql({
  records,
  prevHashes = null,
  mode = "full",
  allowDeletes = false,
  minRetainRatio = 0.85,
  catalogVersion,
  builtAt,
  schemaVersion = 1,
  totalTitleCount = null,
  maxRowsWritten = Infinity,
  prevChildRows = null,
}) {
  const prevMap = (prevHashes && prevHashes.titles && typeof prevHashes.titles === "object")
    ? prevHashes.titles : {};
  const prevCount = Object.keys(prevMap).length;
  const prevPending = (prevHashes && Array.isArray(prevHashes.pending))
    ? prevHashes.pending.map(Number).filter((pk) => Number.isSafeInteger(pk) && pk > 0) : [];
  const canDelete = mode === "full" && !!allowDeletes;

  // Guard against catastrophic silent wipes (e.g. cache miss or upstream outage during full sync):
  // measures retained PRIOR titles (not just total count) so losing 30% of prior titles while
  // adding 30% new titles still trips the guard!
  if (canDelete && prevCount > 0 && minRetainRatio > 0) {
    let retainedPrior = 0;
    for (const rec of records) {
      if (Object.prototype.hasOwnProperty.call(prevMap, String(rec.pk))) retainedPrior++;
    }
    const minAllowed = Math.floor(prevCount * minRetainRatio);
    if (retainedPrior < minAllowed) {
      throw new Error(
        `Refusing destructive full-mode delete: retained ${retainedPrior} of ${prevCount} prior titles (min required ${minAllowed})`
      );
    }
  }

  const fullUpserts = [];
  const scoreUpdates = [];
  // Only drop absent prior hashes when deletions are explicitly enabled and safe
  const nextTitleHashes = canDelete ? {} : { ...prevMap };
  let unchanged = 0;

  const entryOf = (rec) => ({ m: rec.meta_hash, s: rec.score_hash, ...(rec.core_hash ? { c: rec.core_hash } : {}) });
  // Core (everything but awards/source) unchanged since the applied row? `prev.c` once saved; before that
  // (hashes from Layer 1), the meta hash recomputed with the previous row's enrichment values.
  const coreUnchanged = (prev, rec) => (prev.c
    ? !!rec.core_hash && prev.c === rec.core_hash
    : !!rec.meta_hash_prev_enrich && prev.m === rec.meta_hash_prev_enrich);

  for (const rec of records) {
    const pkKey = String(rec.pk);
    const prev = prevMap[pkKey];
    nextTitleHashes[pkKey] = entryOf(rec);

    if (!prev) {
      fullUpserts.push(rec);
    } else if (prev.m === rec.meta_hash) {
      // (a gem D1 still lists that this build drops is written even with matching hashes: a hash saved before
      // REV 175 rounded gem 1-2 down to 0, the same as the new 0)
      if (prev.s !== rec.score_hash || gemDropped(rec)) scoreUpdates.push(rec);
      else unchanged++;
    } else if (coreUnchanged(prev, rec)) {
      // Only awards/source moved: one column UPDATE instead of a full upsert + child-row replacement.
      scoreUpdates.push(rec);
    } else {
      fullUpserts.push(rec);
    }
  }

  // The default budget (80k) fits D1 Free's 100k rows written/day; the account is on Workers Paid (50M a
  // month included), so a run may pass a bigger --max-d1-writes. Anything past the budget is deferred: its saved hash stays at
  // the applied state and its pk joins `pending`, which daily runs re-fetch (never a partly applied run
  // with advanced hashes). Changes to who may see a title are never deferred.
  const childCost = (c) => c.tags * D1_ROW_COST.tag + c.people * D1_ROW_COST.person + c.relations * D1_ROW_COST.relation;
  const newChildren = (r) => ({
    tags: (r.tags || []).length, people: (r.people || []).length, relations: (r.relations || []).length, inRelations: 0,
  });
  const prevChildren = (pk, fallback) => (prevChildRows ? prevChildRows(pk) : null) || fallback;
  const fullCost = (r) => {
    const isNew = !prevMap[String(r.pk)];
    const old = isNew ? null : prevChildren(r.pk, newChildren(r));
    return D1_ROW_COST.titleWrite + childCost(newChildren(r)) + (old ? childCost(old) : 0);
  };
  const deleteCost = (pk) => {
    const old = prevChildren(pk, DELETE_CHILDREN_FALLBACK);
    return D1_ROW_COST.titleDelete + childCost(old) + (old.inRelations || 0) * D1_ROW_COST.relation;
  };
  const columnCost = () => D1_ROW_COST.titleColumn;

  // Removals are emitted ONLY in full mode when `allowDeletes` is true and retain ratio passed
  const deletedPks = [];
  if (canDelete) {
    for (const pkKey of Object.keys(prevMap)) {
      if (!Object.prototype.hasOwnProperty.call(nextTitleHashes, pkKey)) {
        const pk = Number(pkKey);
        if (Number.isInteger(pk) && pk > 0) deletedPks.push(pk);
      }
    }
  }

  let budget = maxRowsWritten - META_ROWS.length * D1_ROW_COST.meta;
  for (const pk of deletedPks) budget -= deleteCost(pk);
  if (budget < 0) {
    throw new Error(`Refusing delta: ${deletedPks.length} deletes alone exceed the ${maxRowsWritten}-row D1 write budget`);
  }
  // Audience changes and gem drops go first and always: a title that became kids-blocked or older-rated must
  // not keep its old, looser row in D1 (the Worker's kids/maxAge filters read D1), and one that stopped being a
  // Hidden gem must not stay listed by its old gem_score, while a backlog drains.
  const audienceFull = fullUpserts.filter(mustApply);
  const audienceColumn = scoreUpdates.filter(mustApply);
  for (const r of audienceFull) budget -= fullCost(r);
  for (const r of audienceColumn) budget -= columnCost(r);
  const deferred = [];
  const keep = (list, cost) => list.filter((r) => {
    if (mustApply(r)) return true;
    const c = cost(r);
    if (c <= budget) { budget -= c; return true; }
    deferred.push(r);
    return false;
  });
  const appliedFull = keep(fullUpserts, fullCost);
  const appliedColumn = keep(scoreUpdates, columnCost);
  fullUpserts.length = 0; fullUpserts.push(...appliedFull);
  scoreUpdates.length = 0; scoreUpdates.push(...appliedColumn);
  for (const r of deferred) {
    const pkKey = String(r.pk);
    const prev = prevMap[pkKey];
    if (!prev) delete nextTitleHashes[pkKey];
    else nextTitleHashes[pkKey] = coreUnchanged(prev, r) && r.core_hash ? { ...prev, c: r.core_hash } : prev;
  }
  // Durable queue: earlier deferrals this run did not see stay queued (unless the title was deleted);
  // everything this run deferred joins it.
  const recordPks = new Set(records.map((r) => r.pk));
  const pending = new Set();
  for (const pk of prevPending) {
    if (!recordPks.has(pk) && !canDelete) pending.add(pk);
  }
  for (const r of deferred) pending.add(r.pk);

  const stmts = [];
  let estRowsWritten = 0;

  // 1. Deletes (full mode only)
  for (const pk of deletedPks) estRowsWritten += deleteCost(pk);
  if (deletedPks.length) {
    for (let i = 0; i < deletedPks.length; i += 200) {
      const slice = deletedPks.slice(i, i + 200).join(",");
      stmts.push(`DELETE FROM title_tags WHERE title_pk IN (${slice});`);
      stmts.push(`DELETE FROM title_people WHERE title_pk IN (${slice});`);
      stmts.push(`DELETE FROM title_relations WHERE from_pk IN (${slice}) OR to_pk IN (${slice});`);
      stmts.push(`DELETE FROM titles WHERE pk IN (${slice});`);
    }
  }

  // 2. Full title upserts (`INSERT ... ON CONFLICT(pk) DO UPDATE`, never `INSERT OR REPLACE`)
  if (fullUpserts.length) {
    const tuples = fullUpserts.map((r) => `(${TITLE_COLS.map((c) => sqlLit(r[c])).join(",")})`);
    stmts.push(
      ...packBatchedInserts(
        `INSERT INTO titles (${TITLE_COLS.join(",")}) VALUES `,
        tuples,
        ` ON CONFLICT(pk) DO UPDATE SET ${TITLE_UPDATE_CLAUSE}`
      )
    );
    for (const r of fullUpserts) estRowsWritten += fullCost(r);

    // Replace child tables ONLY for fullUpserts (never for scoreUpdates!)
    const upsertPks = fullUpserts.map((r) => r.pk);
    for (let i = 0; i < upsertPks.length; i += 200) {
      const slice = upsertPks.slice(i, i + 200).join(",");
      stmts.push(`DELETE FROM title_tags WHERE title_pk IN (${slice});`);
      stmts.push(`DELETE FROM title_people WHERE title_pk IN (${slice});`);
      stmts.push(`DELETE FROM title_relations WHERE from_pk IN (${slice});`);
    }

    const tagTuples = [];
    const peopleTuples = [];
    const relTuples = [];
    for (const r of fullUpserts) {
      for (const tg of r.tags || []) {
        tagTuples.push(`(${r.pk},${sqlLit(tg.tag)},${sqlLit(tg.source)},${sqlLit(tg.weight)},${sqlLit(r.score)})`);
      }
      for (const p of r.people || []) {
        peopleTuples.push(`(${r.pk},${sqlLit(p.personId)},${sqlLit(p.name)},${sqlLit(p.role)},${sqlLit(p.ord)})`);
      }
      for (const rel of r.relations || []) {
        relTuples.push(`(${r.pk},${rel.toPk},${sqlLit(rel.rel)},${sqlLit(rel.ord || 0)})`);
      }
    }

    if (tagTuples.length) {
      stmts.push(...packBatchedInserts(
        "INSERT OR IGNORE INTO title_tags (title_pk,tag,source,weight,title_score) VALUES ",
        tagTuples
      ));
    }
    if (peopleTuples.length) {
      stmts.push(...packBatchedInserts(
        "INSERT OR IGNORE INTO title_people (title_pk,person_id,name,role,ord) VALUES ",
        peopleTuples
      ));
    }
    if (relTuples.length) {
      stmts.push(...packBatchedInserts(
        "INSERT OR IGNORE INTO title_relations (from_pk,to_pk,rel,ord) VALUES ",
        relTuples
      ));
    }
  }

  // 3. Column-only updates: scores and/or awards/source (ZERO child-table writes and ZERO FTS5 trigger fires!)
  for (const r of scoreUpdates) {
    stmts.push(
      `UPDATE titles SET `
      + `awards_mask=${sqlLit(r.awards_mask)},source_material=${sqlLit(r.source_material)},meta_hash=${sqlLit(r.meta_hash)},`
      + `imdb_r=${sqlLit(r.imdb_r)},imdb_v=${sqlLit(r.imdb_v)},`
      + `tmdb_r=${sqlLit(r.tmdb_r)},tmdb_v=${sqlLit(r.tmdb_v)},`
      + `al_r=${sqlLit(r.al_r)},al_v=${sqlLit(r.al_v)},`
      + `tvmaze_r=${sqlLit(r.tvmaze_r)},rt_critic=${sqlLit(r.rt_critic)},rt_audience=${sqlLit(r.rt_audience)},metacritic=${sqlLit(r.metacritic)},`
      + `score=${sqlLit(r.score)},score_conf=${sqlLit(r.score_conf)},source_count=${sqlLit(r.source_count)},`
      + `pop=${sqlLit(r.pop)},gem_score=${sqlLit(r.gem_score)},`
      + `ep_avg=${sqlLit(r.ep_avg)},ep_consistency=${sqlLit(r.ep_consistency)},ep_trend=${sqlLit(r.ep_trend)},`
      + `score_hash=${sqlLit(r.score_hash)},updated_at=${sqlLit(r.updated_at)} `
      + `WHERE pk=${r.pk};`
    );
    estRowsWritten += columnCost(r);
  }

  // 4. Update meta table LAST (version bumps only after all title rows succeed)
  const finalCount = totalTitleCount != null ? totalTitleCount : Object.keys(nextTitleHashes).length;
  const metaValues = {
    schema_version: String(schemaVersion),
    catalog_version: String(catalogVersion),
    built_at: String(builtAt),
    title_count: String(finalCount),
  };
  for (const k of META_ROWS) {
    stmts.push(`INSERT INTO meta (key, value) VALUES (${sqlLit(k)}, ${sqlLit(metaValues[k])}) ON CONFLICT(key) DO UPDATE SET value=excluded.value;`);
    estRowsWritten += D1_ROW_COST.meta;
  }

  // Split into <= 2 MB SQL chunk files for clean `wrangler d1 execute --file`
  const chunks = [];
  let curChunk = "";
  for (const s of stmts) {
    const line = `${s}\n`;
    if (curChunk && Buffer.byteLength(curChunk, "utf8") + Buffer.byteLength(line, "utf8") > MAX_FILE_BYTES) {
      chunks.push(curChunk);
      curChunk = line;
    } else {
      curChunk += line;
    }
  }
  if (curChunk) chunks.push(curChunk);

  return {
    statements: stmts,
    chunks,
    nextHashes: { version: catalogVersion, builtAt, titles: nextTitleHashes, pending: [...pending].sort((a, b) => a - b) },
    deferredPks: deferred.map((r) => r.pk),
    stats: {
      fullUpserts: fullUpserts.length,
      scoreOnlyUpdates: scoreUpdates.length,
      deletes: deletedPks.length,
      unchanged,
      deferred: deferred.length,
      audienceChanges: audienceFull.filter(audienceChanged).length + audienceColumn.filter(audienceChanged).length,
      gemDrops: audienceFull.filter(gemDropped).length + audienceColumn.filter(gemDropped).length,
      gemFollowUps: [...audienceFull, ...audienceColumn].filter((r) => r.gem_follow_up_change === true).length,
      pending: pending.size,
      statementCount: stmts.length,
      chunkCount: chunks.length,
      estimatedRowsWritten: estRowsWritten,
    },
  };
}

/**
 * Writes 1024-way sharded R2 JSON blobs (`<prefix>/<000..3ff>.json`) and asserts every shard
 * stays within `MAX_SHARD_BYTES` (keeping Workers Free JSON.parse well under 10 ms CPU).
 */
export function writeShardedBlobs(outDir, prefix, entriesMap, { bits } = {}) {
  const shards = new Map();
  for (const [key, val] of entriesMap.entries()) {
    const s = shardOf(key, bits);
    if (!shards.has(s)) shards.set(s, {});
    shards.get(s)[key] = val;
  }

  const targetDir = join(outDir, prefix);
  mkdirSync(targetDir, { recursive: true });

  const manifest = {};
  let maxBytes = 0;
  for (const [shard, obj] of shards.entries()) {
    const json = JSON.stringify(obj);
    const bytes = Buffer.byteLength(json, "utf8");
    if (bytes > maxBytes) maxBytes = bytes;
    if (bytes > MAX_SHARD_BYTES) {
      throw new Error(`R2 shard ${prefix}/${shard}.json exceeded MAX_SHARD_BYTES (${bytes} > ${MAX_SHARD_BYTES})`);
    }
    const rel = `${prefix}/${shard}.json`;
    writeFileSync(join(outDir, rel), json);
    manifest[rel] = createHash("sha256").update(json).digest("hex").slice(0, 16);
  }

  return { shardCount: shards.size, maxBytes, manifest };
}

// A shard whose titles all left is overwritten with "{}" (deploy-r2.mjs). A few at a time is normal; a quarter of a
// prefix at once means a source came back empty, so the build stops before anything is uploaded.
export const EMPTIED_SHARDS_MAX_RATIO = 0.25;
const EMPTIED_SHARDS_MIN = 8;

export function assertFewEmptiedShards(prevManifest, nextManifest) {
  const byPrefix = new Map();
  for (const rel of Object.keys(prevManifest || {})) {
    const prefix = rel.slice(0, rel.indexOf("/"));
    const n = byPrefix.get(prefix) || { prev: 0, emptied: 0 };
    n.prev++;
    if (!Object.hasOwn(nextManifest, rel)) n.emptied++;
    byPrefix.set(prefix, n);
  }
  for (const [prefix, { prev, emptied }] of byPrefix) {
    if (emptied > EMPTIED_SHARDS_MIN && emptied > prev * EMPTIED_SHARDS_MAX_RATIO) {
      throw new Error(`R2 ${prefix}: ${emptied} of ${prev} shards would be emptied; a source probably failed (--allow-empty=true, or allow_empty when starting the workflow, to go on)`);
    }
  }
}
