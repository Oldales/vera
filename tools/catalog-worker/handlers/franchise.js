// Catalog Worker franchise route (`/v1/franchise/:id`) with D1-authoritative audience filtering.

import { SCHEMA_VERSION, parseTitleId } from "../../catalog-shared/taxonomy.mjs";
import { SELECT_COLS, formatTitleRow, matchesAudienceMeta, parseBoolParam, parseIntOpt } from "../query-builder.js";
import { readR2ShardJson, resolveTitleRow } from "./routes.js";

export { matchesAudienceMeta };

const D1_FRANCHISE_CHUNK = 75;

function parseFranchiseDateNum(raw) {
  const s = String(raw || "").trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return Number(s.slice(0, 10).replace(/-/g, ""));
  if (/^\d{4}-\d{2}$/.test(s)) return Number(s.replace(/-/g, "")) * 100 + 99;
  if (/^\d{4}$/.test(s)) return Number(s) * 10000 + 9999;
  return null;
}

export function formatFranchiseStub(s) {
  const media = s.media === "movie" ? "movie" : "tv";
  const imdbId = s.imdbId || (/^tt\d{5,12}$/.test(String(s.id || "")) ? String(s.id) : null);
  return {
    id: imdbId || s.id,
    catalogId: s.catalogId || null,
    media,
    type: media === "tv" ? "series" : "movie",
    tmdbId: Number(s.tmdbId) > 0 ? Number(s.tmdbId) : null,
    imdbId,
    title: String(s.title || ""),
    year: s.year ? Number(s.year) : (s.releaseDate ? Number(String(s.releaseDate).slice(0, 4)) || null : null),
    releaseDate: s.releaseDate || null,
    posterPath: s.posterPath || null,
    posterUrl: s.posterUrl || null,
    ...(s.tmdbCol ? { tmdbCol: String(s.tmdbCol) } : {}),
    stub: Boolean(s.stub),
  };
}

function buildFranchiseQueryBatches(uniqueCids, uniquePks, uniqueImdbs) {
  const batches = [];
  const cidSlice0 = uniqueCids.slice(0, D1_FRANCHISE_CHUNK);
  const batch0Room = Math.max(0, D1_FRANCHISE_CHUNK - cidSlice0.length);
  const pkSlice0 = uniquePks.slice(0, batch0Room);
  const imdbRoom0 = Math.max(0, batch0Room - pkSlice0.length);
  const imdbSlice0 = uniqueImdbs.slice(0, imdbRoom0);
  batches.push({ cids: cidSlice0, pks: pkSlice0, imdbs: imdbSlice0 });
  for (let i = cidSlice0.length; i < uniqueCids.length; i += D1_FRANCHISE_CHUNK) {
    batches.push({ cids: uniqueCids.slice(i, i + D1_FRANCHISE_CHUNK), pks: [], imdbs: [] });
  }
  for (let i = pkSlice0.length; i < uniquePks.length; i += D1_FRANCHISE_CHUNK) {
    batches.push({ cids: [], pks: uniquePks.slice(i, i + D1_FRANCHISE_CHUNK), imdbs: [] });
  }
  for (let i = imdbSlice0.length; i < uniqueImdbs.length; i += D1_FRANCHISE_CHUNK) {
    batches.push({ cids: [], pks: [], imdbs: uniqueImdbs.slice(i, i + D1_FRANCHISE_CHUNK) });
  }
  return batches;
}

export async function handleFranchise(env, rawCollectionOrTitleId, params) {
  const raw = String(rawCollectionOrTitleId || "").trim();
  if (!raw || raw.length > 64) return { status: 400, body: { error: "Invalid collectionId" } };

  // Accepts a direct collectionId or a title ID (resolved via R2 `franchise-by-title`, then D1 `collection_id`).
  let cid = raw;
  const isTitleLookup = /^(?:tt\d{5,12}|(?:movie|tv):\d+)$/.test(raw);
  let resolvedTitleRow = null;
  if (isTitleLookup) {
    const r2Cid = await readR2ShardJson(env, "franchise-by-title", raw);
    if (typeof r2Cid === "string" && r2Cid.trim()) {
      cid = r2Cid.trim();
    } else {
      const row = await resolveTitleRow(env, raw);
      if (!row || !row.collection_id) return { status: 404, body: { error: "Franchise not found" } };
      resolvedTitleRow = row;
      cid = String(row.collection_id).trim();
    }
  }

  const kidsSafe = parseBoolParam(params && params.get("kidsSafe"));
  const maxAge = parseIntOpt(params && params.get("maxAge"), 0, 21);
  const includeAdult = parseBoolParam(params && params.get("includeAdult"));
  const audience = { kidsSafe, maxAge, includeAdult };

  let meta = await readR2ShardJson(env, "franchises", cid);
  // Follow aligned `tmdb_col:<id>` -> canonical alias for daily-ingested sequels.
  if (!meta && cid.startsWith("tmdb_col:")) {
    const alias = await readR2ShardJson(env, "franchise-by-title", cid);
    if (typeof alias === "string" && alias.trim() && alias.trim() !== cid) {
      cid = alias.trim();
      meta = await readR2ShardJson(env, "franchises", cid);
    }
  }

  const metaItems = Array.isArray(meta && meta.items) ? meta.items.slice(0, 100) : [];
  const metaPks = [];
  const metaImdbsWithoutPk = [];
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
    if (Number.isInteger(pk) && pk > 0) {
      metaPks.push(pk);
    } else if (imdb) {
      metaImdbsWithoutPk.push(imdb);
    }
  }
  if (isTitleLookup) {
    if (/^tt\d{5,12}$/.test(raw)) {
      metaImdbsWithoutPk.push(raw);
    } else {
      const parsedRaw = parseTitleId(raw);
      if (parsedRaw && Number.isInteger(parsedRaw.pk) && parsedRaw.pk > 0) metaPks.push(parsedRaw.pk);
    }
  }

  // Batch D1 hydration to <= 75 params per statement (`CollectionSpec.lean` Theorem 25) and match
  // only explicit `meta.aliases` aligned to `cid` (never arbitrary per-item `tmdbCol`).
  const metaAliases = Array.isArray(meta && meta.aliases)
    ? meta.aliases.map((a) => String(a || "").trim()).filter((a) => a && a.length <= 64)
    : [];
  const queryBatches = buildFranchiseQueryBatches(
    [...new Set([cid, ...metaAliases])],
    [...new Set(metaPks)],
    [...new Set(metaImdbsWithoutPk)],
  );

  const d1RowByPk = new Map();
  if (resolvedTitleRow && resolvedTitleRow.pk) d1RowByPk.set(resolvedTitleRow.pk, resolvedTitleRow);
  for (const b of queryBatches) {
    const clauses = [];
    const args = [];
    if (b.cids.length === 1) {
      clauses.push("t.collection_id = ?");
      args.push(b.cids[0]);
    } else if (b.cids.length > 1) {
      clauses.push(`t.collection_id IN (${b.cids.map(() => "?").join(",")})`);
      args.push(...b.cids);
    }
    if (b.pks.length) {
      clauses.push(`t.pk IN (${b.pks.map(() => "?").join(",")})`);
      args.push(...b.pks);
    }
    if (b.imdbs.length) {
      clauses.push(`t.imdb_id IN (${b.imdbs.map(() => "?").join(",")})`);
      args.push(...b.imdbs);
    }
    if (!clauses.length) continue;
    const { results } = await env.DB.prepare(
      `SELECT ${SELECT_COLS} FROM titles t WHERE ${clauses.join(" OR ")} ORDER BY COALESCE(t.release_date, '9999') ASC, t.pk ASC LIMIT 120`
    ).bind(...args).all();
    for (const r of Array.isArray(results) ? results : []) {
      if (r && r.pk) d1RowByPk.set(r.pk, r);
    }
  }

  const d1Rows = [...d1RowByPk.values()];
  if (!d1Rows.length && !meta) return { status: 404, body: { error: "Franchise not found" } };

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
    }, audience);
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
    // Merge 0-vote stubs and D1-deferred roster entries carrying fail-closed audience metadata.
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
    }, audience);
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
    const db = parseFranchiseDateNum(b.releaseDate);
    if (da != null && db != null) {
      if (da !== db) return da - db;
    } else if (da != null) {
      return -1;
    } else if (db != null) {
      return 1;
    }
    const ia = String(a.imdbId || a.id || "");
    const ib = String(b.imdbId || b.id || "");
    return ia < ib ? -1 : ia > ib ? 1 : 0;
  });

  return {
    status: 200,
    body: {
      schemaVersion: SCHEMA_VERSION,
      collectionId: cid,
      name: (meta && meta.name) || null,
      items,
    },
  };
}
