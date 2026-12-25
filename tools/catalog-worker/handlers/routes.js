// Catalog Worker core route handlers and shared D1/R2 lookup helpers.

import {
  NEIGHBOR_SHARD_BITS,
  SCHEMA_VERSION,
  parseTitleId,
  shardOf,
  taxonomyPayload,
} from "../../catalog-shared/taxonomy.mjs";
import { semanticSlot, spendEmbedding, vectorStatus } from "../vector-search.js";
import { normalizeRateLimitIp } from "../http-cache.js";
import {
  ADULT_SAFE_SQL,
  KIDS_SAFE_SQL,
  MAX_AGE_SQL,
  SELECT_COLS,
  buildCatalogQuery,
  formatTitleRow,
  matchesAudienceMeta,
  parseBoolParam,
  parseCsvList,
  parseIntOpt,
} from "../query-builder.js";

export async function readR2ShardJson(env, prefix, key) {
  if (!env || !env.BLOBS || typeof env.BLOBS.get !== "function") return null;
  const bits = prefix === "neighbors" ? NEIGHBOR_SHARD_BITS : undefined;
  const objKey = `${prefix}/${shardOf(key, bits)}.json`;
  // Missing shard -> null; failed read or corrupt JSON throws so callers answer 500 (no-store).
  const obj = await env.BLOBS.get(objKey);
  if (!obj) return null;
  const data = await obj.json();
  return data && Object.prototype.hasOwnProperty.call(data, key) ? data[key] : null;
}

export async function resolveTitleRow(env, rawId) {
  const s = String(rawId || "").trim();
  if (!s) return null;
  if (/^tt\d{5,12}$/.test(s)) {
    return env.DB.prepare(`SELECT ${SELECT_COLS} FROM titles t WHERE t.imdb_id = ? LIMIT 1`).bind(s).first();
  }
  const parsed = parseTitleId(s);
  if (parsed) {
    return env.DB.prepare(`SELECT ${SELECT_COLS} FROM titles t WHERE t.pk = ? LIMIT 1`).bind(parsed.pk).first();
  }
  return null;
}

export async function handleHealth(env) {
  const ver = await env.DB.prepare("SELECT value FROM meta WHERE key = 'catalog_version'").first().catch(() => null);
  return {
    status: 200,
    body: {
      ok: true,
      schemaVersion: SCHEMA_VERSION,
      catalogVersion: (ver && ver.value) || null,
      vectorize: !!(env && env.VEC),
      r2: !!(env && env.BLOBS),
      vectors: await vectorStatus(env),
    },
  };
}

export async function handleMeta(env) {
  const { results } = await env.DB.prepare("SELECT key, value FROM meta").all();
  const metaMap = Object.fromEntries((results || []).map((r) => [r.key, r.value]));
  return {
    status: 200,
    body: {
      schemaVersion: SCHEMA_VERSION,
      catalogVersion: metaMap.catalog_version || null,
      builtAt: metaMap.built_at ? Number(metaMap.built_at) : null,
      titleCount: metaMap.title_count ? Number(metaMap.title_count) : 0,
      vectorize: !!(env && env.VEC),
      taxonomy: taxonomyPayload(),
    },
  };
}

export async function handleQuery(env, params, nowMs = Date.now(), opts = {}) {
  const includeOverview = params.get("include") === "overview";
  const built = buildCatalogQuery(params, nowMs, opts);
  if (built.error) return { status: built.status || 400, body: { error: built.error } };
  const { results } = await env.DB.prepare(built.sql).bind(...built.args).all();
  const rows = Array.isArray(results) ? results : [];
  const more = rows.length > built.limit && built.page < 50;
  const pageRows = rows.length > built.limit ? rows.slice(0, built.limit) : rows;
  return {
    status: 200,
    body: {
      schemaVersion: SCHEMA_VERSION,
      page: built.page,
      limit: built.limit,
      more,
      sort: built.sort,
      dir: built.dir,
      gems: !!built.gemsOnly,
      items: pageRows.map((r) => formatTitleRow(r, { includeOverview })),
    },
  };
}

export async function handleTitle(env, rawId, params) {
  const row = await resolveTitleRow(env, rawId);
  if (!row) return { status: 404, body: { error: "Title not found" } };

  const [tagsRes, peopleRes, relsRes, namesakesRes] = await Promise.all([
    env.DB.prepare("SELECT tag, source, weight FROM title_tags WHERE title_pk = ? AND tag NOT LIKE 'sub:%' AND tag NOT LIKE 'kw:%' ORDER BY weight DESC LIMIT 30")
      .bind(row.pk).all(),
    env.DB.prepare("SELECT person_id, name, role, ord FROM title_people WHERE title_pk = ? ORDER BY role ASC, ord ASC")
      .bind(row.pk).all(),
    env.DB.prepare(
      "SELECT r.rel, r.ord, t.id AS target_id, t.imdb_id AS target_imdb, t.media AS target_media, t.title AS target_title, t.year AS target_year, t.poster_path AS target_poster, t.score AS target_score "
      + "FROM title_relations r JOIN titles t ON t.pk = r.to_pk WHERE r.from_pk = ? AND t.is_adult = 0 ORDER BY r.ord ASC LIMIT 40"
    ).bind(row.pk).all(),
    // Same-media exact-title collisions. The + keeps SQLite off the media indexes: without it the live database read
    // every film or show (17-36 thousand rows) for each title page. The pop filter & sort stay in JS for the same reason.
    env.DB.prepare(
      "SELECT id, imdb_id, title, year, runtime, net, status, pop, pk "
      + "FROM titles WHERE title = ? COLLATE NOCASE AND +media = ? AND pk != ? AND is_adult = 0 LIMIT 50"
    ).bind(row.title, row.media, row.pk).all(),
  ]);

  const item = formatTitleRow(row, { includeOverview: true });
  item.sourceMaterial = row.source_material || null;
  item.richTags = (tagsRes.results || []).map((t) => ({ tag: t.tag, source: t.source, weight: t.weight }));
  item.people = (peopleRes.results || []).map((p) => ({ id: p.person_id, name: p.name, role: p.role, ord: p.ord }));
  item.relations = (relsRes.results || []).map((r) => ({
    rel: r.rel,
    id: r.target_imdb || r.target_id,
    catalogId: r.target_id,
    media: r.target_media,
    title: r.target_title,
    year: r.target_year,
    posterPath: r.target_poster,
    score: r.target_score,
  }));
  // Require pop >= 250 so obscure 0-vote shorts never trigger strict namesake disambiguation on mainstream titles.
  item.namesakes = (namesakesRes.results || [])
    .filter((n) => (Number(n.pop) || 0) >= 250)
    .sort((a, b) => ((Number(b.pop) || 0) - (Number(a.pop) || 0)) || ((Number(a.pk) || 0) - (Number(b.pk) || 0)))
    .slice(0, 10)
    .map((n) => ({
      id: n.imdb_id || n.id,
      catalogId: n.id,
      title: n.title,
      year: n.year,
      runtime: n.runtime,
      net: n.net,
      status: n.status,
    }));

  if (params.get("episodes") === "1" && row.media === "tv") {
    item.episodeCurve = await readR2ShardJson(env, "episodes", row.id);
  }

  return { status: 200, body: { schemaVersion: SCHEMA_VERSION, title: item } };
}

export async function handleTitlesBatch(env, params) {
  const ids = parseCsvList(params.get("ids") || "", 60);
  if (!ids.length) return { status: 400, body: { error: "Provide ?ids=..." } };
  const includeOverview = params.get("include") === "overview";

  const imdbs = [];
  const pks = [];
  for (const id of ids) {
    if (/^tt\d{5,12}$/.test(id)) {
      imdbs.push(id);
    } else {
      const parsed = parseTitleId(id);
      if (parsed) pks.push(parsed.pk);
    }
  }
  if (!imdbs.length && !pks.length) {
    return { status: 200, body: { schemaVersion: SCHEMA_VERSION, items: {} } };
  }

  const clauses = [];
  const args = [];
  if (imdbs.length) {
    clauses.push(`t.imdb_id IN (${imdbs.map(() => "?").join(",")})`);
    args.push(...imdbs);
  }
  if (pks.length) {
    clauses.push(`t.pk IN (${pks.map(() => "?").join(",")})`);
    args.push(...pks);
  }

  const { results } = await env.DB.prepare(`SELECT ${SELECT_COLS} FROM titles t WHERE ${clauses.join(" OR ")}`).bind(...args).all();
  const byKey = {};
  for (const r of results || []) {
    const formatted = formatTitleRow(r, { includeOverview });
    byKey[r.id] = formatted;
    if (r.imdb_id) byKey[r.imdb_id] = formatted;
  }
  return { status: 200, body: { schemaVersion: SCHEMA_VERSION, items: byKey } };
}

function indexNeighborPointers(list, selfPk) {
  const byPk = new Map();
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

export async function handleNeighbors(env, rawId, params) {
  const row = await resolveTitleRow(env, rawId);
  if (!row) return { status: 404, body: { error: "Title not found" } };

  // Layer 3 (`semantic=1`) degrades independently: failure returns semantic: null (no-store) without losing Layer 2.
  let slot = null;
  let semanticFailed = false;
  const readSemantic = async () => {
    if (!parseBoolParam(params && params.get("semantic"))) return [];
    try {
      slot = await semanticSlot(env);
      return slot ? await readR2ShardJson(env, `semantic/${slot.slot}`, row.id) : [];
    } catch {
      semanticFailed = true;
      return [];
    }
  };
  const [layer2, rawSemantic] = await Promise.all([readR2ShardJson(env, "neighbors", row.id), readSemantic()]);
  const rawNeighbors = Array.isArray(layer2) ? layer2 : [];
  const semanticPointers = Array.isArray(rawSemantic) ? rawSemantic : [];

  const kidsSafe = parseBoolParam(params && params.get("kidsSafe"));
  const maxAge = parseIntOpt(params && params.get("maxAge"), 0, 21);
  const includeAdult = parseBoolParam(params && params.get("includeAdult"));
  const media = ((params && params.get("media")) || "").toLowerCase();
  const limit = parseIntOpt(params && params.get("limit"), 1, 24) || 18;

  const metaByPk = indexNeighborPointers(rawNeighbors, row.pk);
  const semanticByPk = indexNeighborPointers(semanticPointers, row.pk);
  const pks = [...new Set([...metaByPk.keys(), ...semanticByPk.keys()])];

  const neighbors = [];
  const semantic = [];
  if (pks.length) {
    const where = [`t.pk IN (${pks.map(() => "?").join(",")})`];
    const args = [...pks];
    if (media === "movie" || media === "tv") {
      where.push("t.media = ?");
      args.push(media);
    }
    // 1:1 with CatalogNeighborSpec.filterNeighborsForAudience, enforced live from D1.
    if (maxAge !== null) {
      where.push(MAX_AGE_SQL);
      args.push(maxAge);
    } else if (kidsSafe) {
      where.push(KIDS_SAFE_SQL);
    } else if (!includeAdult) {
      where.push(ADULT_SAFE_SQL);
    }

    // NOT INDEXED: look the ids up by primary key. Given a media filter, SQLite read that whole media index instead.
    const { results } = await env.DB.prepare(
      `SELECT ${SELECT_COLS} FROM titles t NOT INDEXED WHERE ${where.join(" AND ")}`
    ).bind(...args).all();

    const byPk = new Map((results || []).map((r) => [r.pk, formatTitleRow(r)]));
    for (const [pk, n] of semanticByPk) {
      const item = byPk.get(pk);
      if (item && semantic.length < limit) semantic.push({ ...item, sim: Number(n.sim) || 0 });
    }
    for (const [pk, meta] of metaByPk) {
      const item = byPk.get(pk);
      if (!item) continue;
      neighbors.push({
        ...item,
        sim: Number(meta.sim) || 0,
        ...(meta.rel ? { rel: meta.rel } : {}),
        why: Array.isArray(meta.why) ? meta.why : [],
      });
      if (neighbors.length >= limit) break;
    }
  }

  return {
    status: 200,
    body: {
      schemaVersion: SCHEMA_VERSION,
      id: row.imdb_id || row.id,
      catalogId: row.id,
      neighbors,
      ...(semanticFailed ? { semantic: null } : slot ? { semantic, semanticGeneration: slot.generation } : {}),
    },
    noStore: semanticFailed,
  };
}

export async function handlePerson(env, rawPersonId, params) {
  const pid = String(rawPersonId || "").trim();
  if (!/^[pcn]:\d+$/.test(pid)) return { status: 400, body: { error: "personId must be p:<id>, c:<id>, or n:<id>" } };

  const limit = parseIntOpt(params.get("limit"), 1, 60) || 40;
  const page = parseIntOpt(params.get("page"), 1, 20) || 1;
  const offset = (page - 1) * limit;
  const kidsSafe = parseBoolParam(params.get("kidsSafe"));
  const maxAge = parseIntOpt(params.get("maxAge"), 0, 21);
  const includeAdult = parseBoolParam(params.get("includeAdult"));

  const where = ["p.person_id = ?"];
  const args = [pid];
  if (maxAge !== null) {
    where.push(MAX_AGE_SQL);
    args.push(maxAge);
  } else if (kidsSafe) {
    where.push(KIDS_SAFE_SQL);
  } else if (!includeAdult) {
    where.push(ADULT_SAFE_SQL);
  }

  const sql = `SELECT ${SELECT_COLS}, p.name AS person_name, p.role AS person_role `
    + `FROM title_people p JOIN titles t ON t.pk = p.title_pk `
    + `WHERE ${where.join(" AND ")} `
    + `GROUP BY t.pk ORDER BY t.score DESC, t.pk ASC LIMIT ? OFFSET ?`;
  args.push(limit + 1, offset);

  const { results } = await env.DB.prepare(sql).bind(...args).all();
  const rows = results || [];
  const more = rows.length > limit;
  const slice = more ? rows.slice(0, limit) : rows;
  return {
    status: 200,
    body: {
      schemaVersion: SCHEMA_VERSION,
      personId: pid,
      name: slice[0] ? slice[0].person_name : null,
      page,
      limit,
      more,
      items: slice.map((r) => formatTitleRow(r)),
    },
  };
}

const MAX_VIBE_VECTOR_QUERY = 240;

export async function handleVibe(env, params, nowMs = Date.now(), request = null) {
  const q = (params.get("q") || "").trim();
  if (!q) return { status: 400, body: { error: "Provide ?q=..." } };

  let vectorEligible = false;
  if (
    q.length <= MAX_VIBE_VECTOR_QUERY
    && env && env.VEC && env.AI && typeof env.VEC.query === "function" && typeof env.AI.run === "function"
    && env.MOOD_LIMIT && typeof env.MOOD_LIMIT.limit === "function"
  ) {
    vectorEligible = true;
    let rateLimited = false;
    let vectorAllowed = false;
    try {
      const ip = normalizeRateLimitIp(request && request.headers && request.headers.get("CF-Connecting-IP"), "local");
      const lim = await env.MOOD_LIMIT.limit({ key: ip });
      if (!lim || !lim.success) rateLimited = true;
      else vectorAllowed = await spendEmbedding(env, nowMs, ip);
    } catch { vectorAllowed = false; }
    if (rateLimited) return { status: 429, body: { error: "Rate limit exceeded" } };
    if (vectorAllowed) try {
      const emb = await env.AI.run("@cf/baai/bge-small-en-v1.5", { text: [q] });
      const vec = emb && emb.data && emb.data[0];
      if (Array.isArray(vec) && vec.length) {
        const filter = {};
        const media = params.get("media");
        if (media === "movie" || media === "tv") filter.media = media;
        const kidsSafe = parseBoolParam(params.get("kidsSafe"));
        if (kidsSafe) filter.kids_safe = 1;
        const limit = parseIntOpt(params.get("limit"), 1, 50) || 24;
        const vRes = await env.VEC.query(vec, { topK: Math.min(60, limit * 2), filter });
        const ids = (vRes && Array.isArray(vRes.matches) ? vRes.matches : [])
          .map((m) => parseTitleId(m.id))
          .filter(Boolean)
          .map((p) => p.pk);
        if (ids.length) {
          const { results } = await env.DB.prepare(
            `SELECT ${SELECT_COLS} FROM titles t WHERE t.pk IN (${ids.map(() => "?").join(",")})`
          ).bind(...ids).all();
          const byPk = new Map((results || []).map((r) => [r.pk, r]));
          const maxAge = parseIntOpt(params.get("maxAge"), 0, 21);
          const includeAdult = parseBoolParam(params.get("includeAdult"));
          const audience = { kidsSafe, maxAge, includeAdult };
          const items = ids
            .map((pk) => byPk.get(pk))
            .filter(Boolean)
            .filter((r) => matchesAudienceMeta({
              isAdult: r.is_adult,
              kidsBlocked: r.kids_blocked,
              kidsSafe: r.kids_safe,
              unratedKidsSafe: r.unrated_kids_safe,
              ageRating: r.age_rating,
            }, audience))
            .slice(0, limit)
            .map((r) => formatTitleRow(r));
          return { status: 200, body: { schemaVersion: SCHEMA_VERSION, mode: "vectorize", items } };
        }
      }
    } catch { /* fall through to FTS5 */ }
  }

  let fts = await handleQuery(env, params, nowMs, { ftsMode: "and" });
  if (fts.status === 200 && fts.body.items.length < 5) {
    const broad = await handleQuery(env, params, nowMs, { ftsMode: "or" });
    if (broad.status === 200 && broad.body.items.length > fts.body.items.length) fts = broad;
  }
  if (fts.status !== 200) return fts;
  return {
    status: 200,
    ...(vectorEligible ? { noStore: true } : {}),
    body: {
      ...fts.body,
      mode: "fts_fallback",
    },
  };
}
