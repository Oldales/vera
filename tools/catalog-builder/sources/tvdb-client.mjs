// TVDB v4 HTTP client, SQLite cache schema, editorial filters, date helpers, and override loader.

import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
export const DEFAULT_OVERRIDES_PATH = resolve(HERE, "franchise-overrides.json");

const TVDB_BASE = "https://api4.thetvdb.com/v4";
export const TVDB_LIST_MAX_ENTITIES = 40;
export const WIKIDATA_MAX_ENTITIES = 45;
export const ANILIST_MAX_ENTITIES = 100;
export const MAX_CANONICAL_ITEMS = 100;
export const LIST_CACHE_TTL_MS = 14 * 86400 * 1000;
export const ENTITY_CACHE_TTL_MS = 30 * 86400 * 1000;
export const TMDB_COLLECTION_TTL_MS = 7 * 86400 * 1000;
export const STUB_TMDB_TTL_MS = 7 * 86400 * 1000;

const TVDB_EDITORIAL_RE = /\b(thetvdb|awards?|emmys?|oscars?|academy\s+awards?|golden\s+globes?|bafta|critics|(?:best|worst|greatest)\s+(?:of|shows?|series|movies?|films?|tv|episodes?)|top\s+\d+|winners?|nominees?|nominated|originals?|favorites?|favourites?|watchlist|must[\s-]?watch|trending|popular|featured|recommended|coming\s+soon|new\s+releases?|classics?|hall\s+of\s+fame|staff\s+picks?|editor'?s?\s+picks?|century|decade|\d{4}\s+in\s+(tv|film|television|movies)|box\s+office|highest[\s-]?grossing|streaming\s+on|studios)\b/i;
const TVDB_EDITORIAL_TAG_RE = /\b(award|emmy|oscar|editorial|network|studios?|year|decade)\b/i;
export const WIKIDATA_UNIVERSE_RE = /\b(?:(?:cinematic|extended|shared|animated|television|film|movie|monster|dark|dc)\s+universe|arrowverse)\b/i;
export const IMDB_RE = /^tt\d{5,12}$/;
export const ANIME_COLLECTION_RELS = new Set(["prequel", "sequel", "spin_off", "side_story", "alternative", "summary"]);

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

export function isTvdbEditorialList(list) {
  if (!list || !list.name) return true;
  if (TVDB_EDITORIAL_RE.test(String(list.name))) return true;
  const tags = Array.isArray(list.tags) ? list.tags : [];
  for (const t of tags) {
    const tn = typeof t === "string" ? t : String((t && (t.name || t.tagName)) || "");
    if (TVDB_EDITORIAL_TAG_RE.test(tn)) return true;
  }
  return false;
}

export function collectionBaseName(name) {
  const norm = String(name || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().replace(/^the\s+/, "");
  const base = norm.replace(/(?:\s+(?:franchise|collection|universe|trilogy|saga|series))+$/, "").trim();
  return base.length >= 4 ? base : "";
}

export function normalizeReleaseDate(raw) {
  const s = String(raw || "").trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  if (/^\d{4}-\d{2}$/.test(s)) return s;
  if (/^\d{4}$/.test(s)) return s;
  return null;
}

export function parseDateNum(raw) {
  const s = normalizeReleaseDate(raw);
  if (!s) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return Number(s.replace(/-/g, ""));
  if (/^\d{4}-\d{2}$/.test(s)) return Number(s.replace(/-/g, "")) * 100 + 99;
  return Number(s) * 10000 + 9999;
}

export function preferMorePreciseDate(tmdbDate, tvdbDate) {
  const t = normalizeReleaseDate(tmdbDate);
  const v = normalizeReleaseDate(tvdbDate);
  if (t && v) return t.length >= v.length ? t : v;
  return t || v || null;
}

export function isValidTvdbData(payload, expectedId = 0) {
  if (!payload || typeof payload !== "object") return false;
  if (payload.status && String(payload.status).toLowerCase() !== "success") return false;
  const d = payload.data;
  if (!d || typeof d !== "object" || Array.isArray(d)) return false;
  if (expectedId > 0 && d.id !== undefined && Number(d.id) !== expectedId) return false;
  return true;
}

export function tvdbImdbOf(detail) {
  if (!detail || !Array.isArray(detail.remoteIds)) return null;
  let fallback = null;
  for (const r of detail.remoteIds) {
    const id = String((r && r.id) || "").trim();
    if (!IMDB_RE.test(id)) continue;
    if (Number(r && r.type) === 2 || /^imdb$/i.test(String((r && r.sourceName) || ""))) return id;
    if (!fallback) fallback = id;
  }
  return fallback;
}

export function tvdbPosterUrl(raw) {
  const s = String(raw || "").trim();
  if (!s) return null;
  if (/^https:\/\//.test(s)) return s;
  if (s.startsWith("/")) return "https://artworks.thetvdb.com" + s;
  return null;
}

export function ensureTvdbCacheTables(db) {
  if (!db) return;
  db.exec(`
    CREATE TABLE IF NOT EXISTS tvdb_lists (
      list_id INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      is_official INTEGER NOT NULL DEFAULT 1,
      payload_json TEXT NOT NULL,
      fetched_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS tvdb_entities (
      key TEXT PRIMARY KEY,
      media TEXT NOT NULL,
      tvdb_id INTEGER NOT NULL,
      imdb_id TEXT,
      name TEXT,
      release_date TEXT,
      poster_url TEXT,
      fetched_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS tmdb_collections (
      col_id INTEGER PRIMARY KEY,
      payload_json TEXT NOT NULL,
      fetched_at INTEGER NOT NULL
    );
  `);
}

export function createTvdbClient(apiKey, { fetchFn = globalThis.fetch, minDelayMs = 35 } = {}) {
  const key = String(apiKey || "").trim();
  let jwt = null;
  let nextSlotAt = 0;

  async function acquireSlot() {
    if (minDelayMs <= 0) return;
    const now = Date.now();
    const waitUntil = Math.max(now, nextSlotAt);
    nextSlotAt = waitUntil + minDelayMs;
    const wait = waitUntil - now;
    if (wait > 0) await sleep(wait);
  }

  async function login() {
    if (jwt) return { ok: true, token: jwt, status: 200 };
    if (!key) return { ok: false, token: null, status: 0 };
    await acquireSlot();
    let res;
    try {
      res = await fetchFn(`${TVDB_BASE}/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ apikey: key }),
      });
    } catch {
      return { ok: false, token: null, status: 0 };
    }
    if (!res || !res.ok) return { ok: false, token: null, status: (res && res.status) || 0 };
    try {
      const j = await res.json();
      jwt = (j && j.data && j.data.token) || null;
      return jwt ? { ok: true, token: jwt, status: 200 } : { ok: false, token: null, status: 401 };
    } catch {
      return { ok: false, token: null, status: res.status || 0 };
    }
  }

  async function get(path) {
    let auth = await login();
    if (!auth.ok || !auth.token) {
      return { ok: false, notFound: false, loginFailed: true, status: auth.status, data: null };
    }
    let tok = auth.token;
    const url = `${TVDB_BASE}/${path.replace(/^\/+/, "")}`;
    let lastStatus = 0;
    for (let attempt = 0; attempt < 4; attempt++) {
      await acquireSlot();
      let res;
      try {
        res = await fetchFn(url, {
          headers: { Authorization: `Bearer ${tok}`, Accept: "application/json" },
        });
      } catch {
        lastStatus = 0;
        if (attempt < 3) { await sleep(minDelayMs > 0 ? 1000 * (attempt + 1) : 0); continue; }
        return { ok: false, notFound: false, loginFailed: false, status: 0, data: null };
      }
      lastStatus = res ? Number(res.status) || 0 : 0;
      if (lastStatus === 404) {
        return { ok: true, notFound: true, loginFailed: false, status: 404, data: null };
      }
      if (lastStatus === 401 && attempt === 0) {
        jwt = null;
        auth = await login();
        if (!auth.ok || !auth.token) {
          return { ok: false, notFound: false, loginFailed: true, status: auth.status, data: null };
        }
        tok = auth.token;
        continue;
      }
      if (lastStatus === 429 || lastStatus >= 500) {
        if (attempt < 3) {
          const ra = Number(res.headers && res.headers.get && res.headers.get("retry-after"));
          const backoff = minDelayMs > 0
            ? (Number.isFinite(ra) && ra > 0 ? Math.min(30000, ra * 1000) : 1500 * (attempt + 1))
            : 0;
          if (backoff > 0) {
            nextSlotAt = Math.max(nextSlotAt, Date.now() + backoff);
            await sleep(backoff);
          }
          continue;
        }
        return { ok: false, notFound: false, loginFailed: false, status: lastStatus, data: null };
      }
      if (!res || !res.ok) {
        return { ok: false, notFound: false, loginFailed: false, status: lastStatus, data: null };
      }
      try {
        const json = await res.json();
        return { ok: true, notFound: false, loginFailed: false, status: lastStatus, data: json };
      } catch {
        return { ok: false, notFound: false, loginFailed: false, status: lastStatus, data: null };
      }
    }
    return { ok: false, notFound: false, loginFailed: false, status: lastStatus, data: null };
  }

  return { get };
}

export function loadFranchiseOverrides(overridesPath = DEFAULT_OVERRIDES_PATH) {
  if (!overridesPath || !existsSync(overridesPath)) {
    return { supplements: [], franchises: [] };
  }
  const raw = JSON.parse(readFileSync(overridesPath, "utf8"));
  return {
    supplements: Array.isArray(raw && raw.supplements) ? raw.supplements : [],
    franchises: Array.isArray(raw && raw.franchises) ? raw.franchises : [],
  };
}
