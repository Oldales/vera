// `POST /v1/moods/search`: titles that fit a viewer's own description (Layer 3).
// Rules: vera/proofs/CatalogVectorSpec.lean, through tools/catalog-shared/vector.mjs.
//
// Privacy: the description arrives in the body, goes to Workers AI once and is dropped. It's never in a URL, a
// cache, a log line or an error. Off unless VECTOR_MOODS is "1"; the app asks the viewer first.

import { SCHEMA_VERSION, parseTitleId } from "../catalog-shared/taxonomy.mjs";
import { normalizeRateLimitIp } from "./http-cache.js";
import {
  ACTIVE_MANIFEST_KEY,
  DESCRIPTION_MAX,
  DESCRIPTION_MIN,
  EMBED_MODEL,
  FORYOU_MATCH_FLOOR_MILLI,
  FORYOU_MAX_NEG,
  FORYOU_MAX_SEEDS,
  FORYOU_TOP_K,
  VECTOR_TOP_K,
  buildTasteCentroids,
  embedPayload,
  excludeForYou,
  extractEmbeddings,
  hydrateRanked,
  keywordTerms,
  manifestUsable,
  normalizeText,
  pksFromMatches,
  queryInput,
  rrfFuse,
  searchOutcome,
  validVector,
  vectorizeFilter,
  wantedText,
} from "../catalog-shared/vector.mjs";

export const MOOD_SEARCH_PATH = "/v1/moods/search";
export const FORYOU_SEARCH_PATH = "/v1/for-you/search";
export const MOOD_SEARCH_LIMIT = 60;
const MAX_BODY_BYTES = 4096;
const FORYOU_MAX_BODY_BYTES = 16384;
const FORYOU_MAX_EXCLUDE = 250;
const GET_IDS_BATCH = 20;
const MANIFEST_TTL_MS = 60 * 1000;
const EMBED_TIMEOUT_MS = 1500;
const SEARCH_TIMEOUT_MS = 1500;
/** D1 takes 100 bound values a statement; the Worker stays at 90 everywhere. */
const MAX_BINDS = 90;
/** Below this many IDs a statement, one page would take too many statements. */
const MIN_IDS_PER_STATEMENT = 20;

let manifestCache = null;
export function clearVectorCaches() {
  manifestCache = null;
}

// ============================================================================
// The request
// ============================================================================

const int = (min, max) => (v) => /^\d{1,7}$/.test(v) && Number(v) >= min && Number(v) <= max;
const list = (max, ok) => (v) => {
  const parts = v.split(",");
  return parts.length <= max && parts.every((p) => ok(p));
};
const flag = (v) => /^(?:0|1|true|false)$/.test(v);
const id = int(1, 9999999);
const slug = (v) => /^[a-z0-9][a-z0-9_ -]{0,39}$/i.test(v);
const oneOf = (...values) => (v) => values.includes(v);
const isoDate = (v) => /^\d{4}-\d{2}-\d{2}$/.test(v) && new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v;
const safely = (ok) => (v) => {
  try { return ok(v); } catch (err) {
    if (err instanceof RangeError) return false; // an impossible date
    throw err;
  }
};

/**
 * The filters of `/v1/query`, by the same names and limits. That route drops a value it can't read; here the answer
 * is a refusal, because a dropped rule would let titles through that the viewer ruled out.
 */
const FILTERS = {
  media: oneOf("all", "movie", "tv"),
  kidsSafe: flag,
  maxAge: int(0, 21),
  includeAdult: flag,
  isAnime: flag,
  hasImdb: flag,
  genres: list(8, id),
  anyGenres: list(10, id),
  excludeGenres: list(10, id),
  excludeTvGenres: list(10, id),
  subgenres: list(8, slug),
  allSubgenres: list(6, slug),
  excludeSubgenres: list(10, slug),
  keywords: list(10, id),
  excludeKeywords: list(10, id),
  languages: list(8, (v) => v === "other" || /^[a-z]{2,3}$/.test(v)),
  decades: list(20, (v) => v === "1900" || (/^(?:19|20)\d0$/.test(v) && Number(v) >= 1930 && Number(v) <= 2090)),
  yearMin: int(1880, 2100),
  yearMax: int(1880, 2100),
  releasedAfter: safely(isoDate),
  releasedBefore: safely(isoDate),
  digitalOnly: flag,
  minScore: int(0, 1000),
  minConf: int(0, 1000),
  maxPop: int(0, 1000),
  runtimeMin: int(1, 1000),
  runtimeMax: int(1, 1000),
  maxTotalRuntime: int(1, 100000),
  status: list(6, slug),
  awards: list(12, slug),
  sourceMaterial: list(8, slug),
  company: id,
  network: id,
  gems: flag,
};

/**
 * @returns {{error:string}|{description:string, limit:number, params:URLSearchParams}}
 * The error names the field, never what was in it.
 */
export function parseMoodSearch(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return { error: "Body must be a JSON object" };
  for (const key of Object.keys(body)) {
    if (!["v", "description", "filters", "limit"].includes(key)) return { error: "Unknown field in body" };
  }
  if (body.v !== 1) return { error: "Unsupported version" };
  if (typeof body.description !== "string") return { error: "description must be text" };
  const description = normalizeText(body.description);
  if (description.length < DESCRIPTION_MIN || description.length > DESCRIPTION_MAX) {
    return { error: `description must be ${DESCRIPTION_MIN} to ${DESCRIPTION_MAX} characters` };
  }
  const limit = body.limit === undefined ? MOOD_SEARCH_LIMIT : body.limit;
  if (!Number.isInteger(limit) || limit < 1 || limit > MOOD_SEARCH_LIMIT) return { error: "limit must be 1 to 60" };

  const filters = body.filters === undefined ? {} : body.filters;
  if (!filters || typeof filters !== "object" || Array.isArray(filters)) return { error: "filters must be an object" };
  const params = new URLSearchParams();
  for (const [name, raw] of Object.entries(filters)) {
    const ok = Object.hasOwn(FILTERS, name) ? FILTERS[name] : null;
    if (!ok) return { error: "Unknown filter" };
    if (typeof raw !== "string" && typeof raw !== "number" && typeof raw !== "boolean") return { error: `Invalid filter: ${name}` };
    const value = String(raw);
    if (value.length > 400 || !ok(value)) return { error: `Invalid filter: ${name}` };
    params.set(name, value);
  }
  return { description, limit, params };
}

/** The body as text, or null once it's over the limit: a longer one is never read to its end. */
async function readBounded(request, maxBytes) {
  if (!request.body) return "";
  const reader = request.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) { all.set(c, at); at += c.byteLength; }
  return new TextDecoder("utf-8").decode(all);
}

// ============================================================================
// Steps
// ============================================================================

const within = (promise, ms) => {
  let timer;
  const late = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("timeout")), ms); });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
};

async function activeManifest(env, now) {
  if (manifestCache && now - manifestCache.at < MANIFEST_TTL_MS && now >= manifestCache.at) return manifestCache.manifest;
  const object = env.BLOBS ? await env.BLOBS.get(ACTIVE_MANIFEST_KEY) : null;
  const manifest = object ? JSON.parse(await object.text()) : null;
  manifestCache = { at: now, manifest };
  return manifest;
}

/** What `/v1/meta` and `/v1/health` say about it. */
export async function vectorStatus(env, now = Date.now()) {
  const manifest = await activeManifest(env, now).catch(() => null);
  return {
    moods: env.VECTOR_MOODS === "1",
    neighbors: env.SEMANTIC_NEIGHBORS === "1",
    forYou: env.VECTOR_FOR_YOU === "1",
    generation: manifestUsable(manifest) ? manifest.generation : null,
  };
}

/** The semantic neighbour list the live generation points at, or null. Throws when the manifest can't be read. */
export async function semanticSlot(env, now = Date.now()) {
  if (env.SEMANTIC_NEIGHBORS !== "1") return null;
  const manifest = await activeManifest(env, now);
  const n = manifestUsable(manifest) ? manifest.neighbors : null;
  return n && (n.slot === "a" || n.slot === "b") ? { slot: n.slot, generation: String(n.generation || "") } : null;
}

const DEFAULT_VECTOR_IP_DAILY_CAP = 50;
let lastIpSpendPruneDay = "";

async function hashRateLimitIp(ip, day, salt = "") {
  const material = `${salt || "vera-ip-v1"}:${day}:${String(ip || "unknown")}`;
  const bytes = new TextEncoder().encode(material);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest).slice(0, 16), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** One more embedding today, counted before it's made. Enforces per-IP daily share before global VECTOR_DAILY_CAP. */
export async function spendEmbedding(env, now, clientIp = null) {
  const cap = Number(env.VECTOR_DAILY_CAP);
  if (!Number.isInteger(cap) || cap < 1) return false;
  const day = new Date(now).toISOString().slice(0, 10);
  if (clientIp) {
    const rawIpCap = env.VECTOR_IP_DAILY_CAP;
    const ipCap = rawIpCap === undefined || rawIpCap === null || rawIpCap === "" ? DEFAULT_VECTOR_IP_DAILY_CAP : Number(rawIpCap);
    if (!Number.isInteger(ipCap) || ipCap < 1) return false;
    if (lastIpSpendPruneDay !== day) {
      lastIpSpendPruneDay = day;
      await env.DB.prepare("DELETE FROM vector_ip_spend WHERE day < ?").bind(day).run().catch(() => {});
    }
    const ipHash = await hashRateLimitIp(clientIp, day, env.VECTOR_IP_SALT || "");
    const ipRow = await env.DB.prepare(
      "INSERT INTO vector_ip_spend (day, ip_hash, n) VALUES (?, ?, 1) ON CONFLICT(day, ip_hash) DO UPDATE SET n = n + 1 WHERE n < ? RETURNING n"
    ).bind(day, ipHash, ipCap).first();
    if (!ipRow) return false;
  }
  const row = await env.DB.prepare(
    "INSERT INTO vector_spend (day, n) VALUES (?, 1) ON CONFLICT(day) DO UPDATE SET n = n + 1 WHERE n < ? RETURNING n"
  ).bind(day, cap).first();
  return !!row;
}

async function embedQuery(env, text) {
  const out = await within(env.AI.run(EMBED_MODEL, embedPayload([queryInput(text)])), EMBED_TIMEOUT_MS);
  const vectors = extractEmbeddings(out);
  const vector = vectors && vectors.length === 1 ? vectors[0] : null;
  if (!validVector(vector)) throw new Error("invalid vector");
  return vector;
}

async function searchIndex(index, vector, filter, topK = VECTOR_TOP_K, { minScore = null, timeoutMs = SEARCH_TIMEOUT_MS } = {}) {
  const res = await within(index.query(vector, {
    topK,
    returnValues: false,
    returnMetadata: "none",
    ...(filter ? { filter } : {}),
  }), timeoutMs);
  if (!res || !Array.isArray(res.matches)) throw new Error("invalid answer");
  const matches = minScore === null
    ? res.matches
    : res.matches.filter((m) => m && typeof m.score === "number" && Number.isFinite(m.score) && m.score >= minScore);
  return pksFromMatches(matches);
}

async function searchKeywords(env, description, params, buildCatalogPredicates, now) {
  const terms = keywordTerms(description);
  if (!terms.length) return [];
  const withText = new URLSearchParams(params);
  withText.set("q", terms.join(" "));
  // Titles with every word of it. Those with any of them made the fused list worse (tools/catalog-eval/README.md).
  const { where, args, ftsQuery } = buildCatalogPredicates(withText, now, { ftsMode: "and" });
  if (!ftsQuery) return [];
  // Pin FTS first. Otherwise a media + release date range can make SQLite
  // repeat the entire MATCH for every title in that range and overload D1.
  const { results } = await env.DB.prepare(
    `SELECT t.pk FROM titles_fts CROSS JOIN titles t ON t.pk = titles_fts.rowid WHERE ${where.join(" AND ")} `
    + `ORDER BY bm25(titles_fts) ASC, t.pk ASC LIMIT ${VECTOR_TOP_K}`
  ).bind(...args).all();
  return (results || []).map((r) => r.pk);
}

/** The live rows of these titles that pass every filter. Each statement carries all of the filter's values.
 *  NOT INDEXED: by primary key, never through an index of the filter's (a media one holds every film or show). */
async function hydrateRows(env, pks, predicates, selectCols) {
  const perStatement = MAX_BINDS - predicates.args.length;
  const statements = [];
  for (let i = 0; i < pks.length; i += perStatement) {
    const part = pks.slice(i, i + perStatement);
    const where = [`t.pk IN (${part.map(() => "?").join(",")})`, ...predicates.where];
    statements.push(env.DB.prepare(`SELECT ${selectCols} FROM titles t NOT INDEXED WHERE ${where.join(" AND ")}`).bind(...part, ...predicates.args));
  }
  const rows = new Map();
  if (!statements.length) return rows;
  for (const r of await env.DB.batch(statements)) {
    for (const row of r.results || []) rows.set(row.pk, row);
  }
  return rows;
}

const reasonOf = (err) => (err && err.message === "timeout" ? "timeout" : "error");

/**
 * Everything after the request was accepted.
 * @param deps `{ buildCatalogPredicates, formatTitleRow, selectCols }` from worker.js
 */
export async function runMoodSearch(env, { description, limit, params }, deps, now = Date.now(), clientIp = null) {
  const started = Date.now();
  const ms = {};
  const counts = { vector: 0, keyword: 0, fused: 0, passed: 0 };
  const step = async (name, work) => {
    const at = Date.now();
    try { return await work(); } finally { ms[name] = Date.now() - at; }
  };
  const state = { enabled: true, usable: false, budget: false, embedded: false, vector: false, keyword: false, rows: false };
  let generation = null;
  const finish = (reason, items) => {
    ms.total = Date.now() - started;
    const mode = searchOutcome(state);
    if (mode === "unavailable") return { ok: false, reason: reason || "unavailable", generation, counts, ms };
    return { ok: true, mode, generation, counts, ms, items };
  };

  const predicates = deps.buildCatalogPredicates(params, now);
  if (MAX_BINDS - predicates.args.length < MIN_IDS_PER_STATEMENT) return { status: 400, error: "Too many filters" };

  let manifest = null;
  try {
    manifest = await step("manifest", () => activeManifest(env, now));
  } catch { return finish("manifest"); }
  const index = manifestUsable(manifest) ? env[`VEC_TITLES_${manifest.slot.toUpperCase()}`] : null;
  if (!index || !env.AI) return finish("no_index");
  state.usable = true;
  generation = manifest.generation;

  try {
    state.budget = await step("budget", () => spendEmbedding(env, now, clientIp));
  } catch { return finish("budget_error"); }
  if (!state.budget) return finish("budget");

  const keywordSearch = step("keyword", () => searchKeywords(env, wantedText(description), params, deps.buildCatalogPredicates, now))
    .then((value) => ({ value }), (error) => ({ error }));
  let vector;
  try {
    vector = await step("embed", () => embedQuery(env, wantedText(description)));
    state.embedded = true;
  } catch (err) {
    await keywordSearch;
    return finish(`embed_${reasonOf(err)}`);
  }

  const near = await step("vector", () => searchIndex(index, vector, vectorizeFilter(params))
    .then((value) => ({ value }), (error) => ({ error })));
  const keyword = await keywordSearch;
  if (near.error) return finish(`index_${reasonOf(near.error)}`);
  state.vector = true;
  state.keyword = !keyword.error;
  counts.vector = near.value.length;
  counts.keyword = keyword.error ? 0 : keyword.value.length;

  const ranked = rrfFuse([near.value, ...(keyword.error ? [] : [keyword.value])]).map((r) => r.pk);
  counts.fused = ranked.length;
  let rows;
  try {
    rows = await step("rows", () => hydrateRows(env, ranked, predicates, deps.selectCols));
    state.rows = true;
  } catch { return finish("database"); }
  counts.passed = rows.size;
  return finish(null, hydrateRanked(rows, limit, ranked).map((pk) => deps.formatTitleRow(rows.get(pk), { includeOverview: true })));
}

/**
 * The route: `{ status, body }`, never cached.
 * Order matters: the switch and the limits come before the body is read, and the body before anything is spent.
 */
export async function handleMoodSearch(request, env, deps, { now = Date.now(), log = console.log } = {}) {
  if (env.VECTOR_MOODS !== "1") return { status: 200, body: { ok: false, reason: "disabled" } };

  // Without its limiter the route stays shut: every request here costs money.
  if (!env.MOOD_LIMIT || typeof env.MOOD_LIMIT.limit !== "function") return { status: 200, body: { ok: false, reason: "limiter" } };
  const clientIp = normalizeRateLimitIp(request.headers.get("CF-Connecting-IP"), "local");
  let allowed;
  try {
    allowed = (await env.MOOD_LIMIT.limit({ key: clientIp })).success;
  } catch { return { status: 200, body: { ok: false, reason: "limiter" } }; }
  if (!allowed) return { status: 429, body: { ok: false, reason: "rate" } };

  const type = (request.headers.get("Content-Type") || "").split(";")[0].trim().toLowerCase();
  if (type !== "application/json") return { status: 415, body: { error: "Content-Type must be application/json" } };
  const text = await readBounded(request, MAX_BODY_BYTES);
  if (text === null) return { status: 413, body: { error: "Body too large" } };
  let json;
  try { json = JSON.parse(text); } catch { return { status: 400, body: { error: "Body must be JSON" } }; }
  const parsed = parseMoodSearch(json);
  if (parsed.error) return { status: 400, body: { error: parsed.error } };

  const result = await runMoodSearch(env, parsed, deps, now, clientIp);
  if (result.status === 400) return { status: 400, body: { error: result.error } };
  const { ok, reason = null, mode = null, generation, counts, ms, items } = result;
  log(JSON.stringify({ event: "mood_search", ok, reason, mode, generation, counts, ms, returned: items ? items.length : 0 }));
  return {
    status: 200,
    body: ok
      ? { schemaVersion: SCHEMA_VERSION, ok, mode, generation, counts, items }
      : { schemaVersion: SCHEMA_VERSION, ok, reason, generation },
  };
}

// ============================================================================
// POST /v1/for-you/search (multi-cluster taste-centroid vector retrieval; $0 AI)
// ============================================================================

const isMediaId = (raw, media) => {
  if (typeof raw !== "string" || raw.length > 24) return null;
  const parsed = parseTitleId(raw);
  return parsed && parsed.media === media ? parsed : null;
};

/**
 * Validates a `/v1/for-you/search` body. Errors name only the field, never seed IDs.
 */
export function parseForYouSearch(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return { error: "Body must be a JSON object" };
  for (const key of Object.keys(body)) {
    if (!["v", "media", "seeds", "negIds", "exclude", "filters", "limit"].includes(key)) return { error: "Unknown field in body" };
  }
  if (body.v !== 1) return { error: "Unsupported version" };
  if (body.media !== "movie" && body.media !== "tv") return { error: "media must be movie or tv" };
  const media = body.media;
  if (!Array.isArray(body.seeds) || !body.seeds.length || body.seeds.length > FORYOU_MAX_SEEDS) {
    return { error: `seeds must have 1 to ${FORYOU_MAX_SEEDS} entries` };
  }
  const bySeedId = new Map();
  for (const s of body.seeds) {
    if (!s || typeof s !== "object" || Array.isArray(s)) return { error: "Invalid seed entry" };
    for (const k of Object.keys(s)) {
      if (k !== "id" && k !== "w") return { error: "Invalid seed entry" };
    }
    const parsed = isMediaId(s.id, media);
    if (!parsed || typeof s.w !== "number" || !Number.isInteger(s.w) || s.w < 1 || s.w > 1000) {
      return { error: "Invalid seed entry" };
    }
    const w = s.w;
    const prev = bySeedId.get(parsed.id);
    if (!prev || w > prev.w) bySeedId.set(parsed.id, { id: parsed.id, pk: parsed.pk, w });
  }
  const negIds = [];
  if (body.negIds !== undefined) {
    if (!Array.isArray(body.negIds) || body.negIds.length > FORYOU_MAX_NEG) {
      return { error: `negIds must have at most ${FORYOU_MAX_NEG} entries` };
    }
    const seenNeg = new Set();
    for (const raw of body.negIds) {
      const parsed = isMediaId(raw, media);
      if (!parsed) return { error: "Invalid negIds entry" };
      if (!seenNeg.has(parsed.id)) { seenNeg.add(parsed.id); negIds.push(parsed); }
    }
  }
  const excludePks = new Set();
  for (const s of bySeedId.values()) excludePks.add(s.pk);
  for (const n of negIds) excludePks.add(n.pk);
  if (body.exclude !== undefined) {
    if (!Array.isArray(body.exclude) || body.exclude.length > FORYOU_MAX_EXCLUDE) {
      return { error: `exclude must have at most ${FORYOU_MAX_EXCLUDE} entries` };
    }
    for (const raw of body.exclude) {
      const parsed = isMediaId(raw, media);
      if (!parsed) return { error: "Invalid exclude entry" };
      excludePks.add(parsed.pk);
    }
  }
  const limit = body.limit === undefined ? FORYOU_TOP_K : body.limit;
  if (!Number.isInteger(limit) || limit < 1 || limit > FORYOU_TOP_K) return { error: `limit must be 1 to ${FORYOU_TOP_K}` };

  const filters = body.filters === undefined ? {} : body.filters;
  if (!filters || typeof filters !== "object" || Array.isArray(filters)) return { error: "filters must be an object" };
  const params = new URLSearchParams();
  params.set("media", media);
  for (const [name, raw] of Object.entries(filters)) {
    if (name !== "kidsSafe" && name !== "maxAge" && name !== "includeAdult") return { error: "Unknown filter" };
    if (typeof raw !== "string" && typeof raw !== "number" && typeof raw !== "boolean") return { error: `Invalid filter: ${name}` };
    const val = String(raw);
    if (!FILTERS[name](val)) return { error: `Invalid filter: ${name}` };
    params.set(name, val);
  }
  return { media, seeds: [...bySeedId.values()], negIds, excludePks, limit, params };
}

/**
 * Multi-cluster taste-centroid vector retrieval over Vectorize (`getByIds` + `query`) and D1 hydration.
 * Uses $0 Workers AI embedding calls, never caches, and never logs title IDs.
 */
export async function handleForYouSearch(request, env, deps, { now = Date.now(), log = console.log } = {}) {
  if (env.VECTOR_FOR_YOU !== "1") return { status: 200, body: { ok: false, reason: "disabled" } };
  if (!env.FOR_YOU_LIMIT || typeof env.FOR_YOU_LIMIT.limit !== "function") {
    return { status: 200, body: { ok: false, reason: "limiter" } };
  }
  try {
    const ip = normalizeRateLimitIp(request.headers.get("CF-Connecting-IP"), "unknown");
    const { success } = await env.FOR_YOU_LIMIT.limit({ key: `fy:${ip}` });
    if (!success) return { status: 429, body: { ok: false, reason: "rate" } };
  } catch {
    return { status: 200, body: { ok: false, reason: "limiter" } };
  }
  const type = (request.headers.get("Content-Type") || "").split(";")[0].trim().toLowerCase();
  if (type !== "application/json") return { status: 415, body: { error: "Content-Type must be application/json" } };
  const text = await readBounded(request, FORYOU_MAX_BODY_BYTES);
  if (text === null) return { status: 413, body: { error: "Body too large" } };
  let json;
  try { json = JSON.parse(text); } catch { return { status: 400, body: { error: "Body must be JSON" } }; }
  const parsed = parseForYouSearch(json);
  if (parsed.error) return { status: 400, body: { error: parsed.error } };

  const started = Date.now();
  let generation = null;
  let clusters = 0;
  const finish = (reason, items = null) => {
    const ok = !reason;
    log(JSON.stringify({
      event: "for_you_search", ok, reason: reason || null, generation,
      clusters, seeds: parsed.seeds.length, negs: parsed.negIds.length,
      returned: items ? items.length : 0, ms: Date.now() - started,
    }));
    return {
      status: 200,
      body: ok
        ? { schemaVersion: SCHEMA_VERSION, ok: true, generation, clusters, items }
        : { schemaVersion: SCHEMA_VERSION, ok: false, reason, generation },
    };
  };

  let manifest;
  try { manifest = await activeManifest(env, now); } catch { return finish("manifest_error"); }
  if (!manifestUsable(manifest)) return finish("no_index");
  const index = env[`VEC_TITLES_${manifest.slot.toUpperCase()}`];
  if (!index || typeof index.getByIds !== "function" || typeof index.query !== "function") return finish("no_index");
  generation = manifest.generation;

  const params = new URLSearchParams(parsed.params);
  params.set("releasedBefore", new Date(now).toISOString().slice(0, 10));
  const predicates = deps.buildCatalogPredicates(params, now);
  if (predicates.args.length > MAX_BINDS - MIN_IDS_PER_STATEMENT) {
    return { status: 400, body: { error: "Too many filter values" } };
  }

  const allLookupIds = [...new Set([...parsed.seeds.map((s) => s.id), ...parsed.negIds.map((n) => n.id)])];
  const vecById = new Map();
  try {
    const batches = [];
    for (let i = 0; i < allLookupIds.length; i += GET_IDS_BATCH) batches.push(allLookupIds.slice(i, i + GET_IDS_BATCH));
    const pages = await Promise.all(batches.map((ids) => within(index.getByIds(ids), 1200)));
    for (const page of pages) {
      for (const entry of Array.isArray(page) ? page : []) {
        if (entry && typeof entry.id === "string" && validVector(entry.values)) vecById.set(entry.id, entry.values);
      }
    }
  } catch (err) {
    return finish(`index_${reasonOf(err)}`);
  }

  const posEntries = parsed.seeds
    .map((s) => ({ pk: s.pk, w: s.w, vector: vecById.get(s.id) }))
    .filter((e) => !!e.vector);
  if (!posEntries.length) return finish(null, []);

  const negVectors = parsed.negIds.map((n) => vecById.get(n.id)).filter(Boolean);
  const centroids = buildTasteCentroids(posEntries, negVectors);
  clusters = centroids.length;
  if (!centroids.length) return finish(null, []);

  const vFilter = vectorizeFilter(params);
  let lists;
  try {
    const minScore = FORYOU_MATCH_FLOOR_MILLI / 1000;
    lists = await Promise.all(centroids.map((c) => searchIndex(index, c, vFilter, FORYOU_TOP_K, { minScore, timeoutMs: 1400 })));
  } catch (err) {
    return finish(`index_${reasonOf(err)}`);
  }

  const fused = rrfFuse(lists).map((r) => r.pk);
  const filtered = excludeForYou(parsed.excludePks, fused);
  let rows;
  try {
    rows = await hydrateRows(env, filtered.slice(0, FORYOU_TOP_K * 2), predicates, deps.selectCols);
  } catch {
    return finish("database");
  }
  const items = hydrateRanked(rows, parsed.limit, filtered).map((pk) => deps.formatTitleRow(rows.get(pk)));
  return finish(null, items);
}
