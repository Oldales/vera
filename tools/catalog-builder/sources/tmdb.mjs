// TMDB metadata hydrator with persistent SQLite disk cache, media-split append_to_response,
// Vera TitleMetadataSpec release-date & brand-dedup parity, incremental /changes, and daily trending sync.

import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { extractMovieRelease, selectBrandPills } from "../../../vera/core/title-metadata.js";
import { extractCertAndAge } from "../../catalog-shared/scoring.mjs";

const TMDB_BASE = "https://api.themoviedb.org/3";

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

export function openTmdbCache(filePath = ":memory:") {
  const db = new DatabaseSync(filePath);
  db.exec(`
    CREATE TABLE IF NOT EXISTS imdb_map (
      imdb_id TEXT PRIMARY KEY,
      media TEXT,
      tmdb_id INTEGER,
      not_found INTEGER NOT NULL DEFAULT 0,
      checked_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS details (
      key TEXT PRIMARY KEY,
      media TEXT NOT NULL,
      tmdb_id INTEGER NOT NULL,
      imdb_id TEXT,
      payload_json TEXT NOT NULL,
      fetched_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_details_imdb ON details(imdb_id) WHERE imdb_id IS NOT NULL;
  `);

  const getMapStmt = db.prepare("SELECT media, tmdb_id, not_found, checked_at FROM imdb_map WHERE imdb_id = ?");
  const putMapStmt = db.prepare(
    "INSERT INTO imdb_map (imdb_id, media, tmdb_id, not_found, checked_at) VALUES (?, ?, ?, ?, ?) "
    + "ON CONFLICT(imdb_id) DO UPDATE SET media=excluded.media, tmdb_id=excluded.tmdb_id, not_found=excluded.not_found, checked_at=excluded.checked_at"
  );
  const getDetailStmt = db.prepare("SELECT payload_json, fetched_at FROM details WHERE key = ?");
  const putDetailStmt = db.prepare(
    "INSERT INTO details (key, media, tmdb_id, imdb_id, payload_json, fetched_at) VALUES (?, ?, ?, ?, ?, ?) "
    + "ON CONFLICT(key) DO UPDATE SET imdb_id=excluded.imdb_id, payload_json=excluded.payload_json, fetched_at=excluded.fetched_at"
  );

  return {
    db,
    getImdbMap(imdbId) { return getMapStmt.get(imdbId) || null; },
    putImdbMap(imdbId, media, tmdbId, notFound = 0, now = Date.now()) {
      putMapStmt.run(imdbId, media || null, tmdbId || null, notFound ? 1 : 0, now);
    },
    getDetail(media, tmdbId) {
      const row = getDetailStmt.get(`${media}:${tmdbId}`);
      if (!row) return null;
      return { payload: JSON.parse(row.payload_json), fetchedAt: row.fetched_at };
    },
    putDetail(media, tmdbId, imdbId, payload, now = Date.now()) {
      putDetailStmt.run(`${media}:${tmdbId}`, media, Number(tmdbId), imdbId || null, JSON.stringify(payload), now);
    },
    allDetails() {
      return db.prepare("SELECT media, tmdb_id, imdb_id, payload_json, fetched_at FROM details").all()
        .map((r) => ({ media: r.media, tmdbId: r.tmdb_id, imdbId: r.imdb_id, payload: JSON.parse(r.payload_json), fetchedAt: r.fetched_at }));
    },
    close() { db.close(); },
  };
}

export function createTmdbClient(apiKey, { fetchFn = globalThis.fetch, minDelayMs = 28 } = {}) {
  const token = String(apiKey || "").trim();
  const isBearer = token.startsWith("eyJ");
  // Serialized rate-gate timestamp so concurrent workers stay politely under TMDB's ~40 req/sec limit
  let nextSlotAt = 0;

  async function acquireSlot() {
    if (minDelayMs <= 0) return;
    const now = Date.now();
    const waitUntil = Math.max(now, nextSlotAt);
    nextSlotAt = waitUntil + minDelayMs;
    const wait = waitUntil - now;
    if (wait > 0) await sleep(wait);
  }

  async function get(path, params = {}) {
    const u = new URL(`${TMDB_BASE}/${path.replace(/^\/+/, "")}`);
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== null && v !== "") u.searchParams.set(k, String(v));
    }
    if (!isBearer && token) u.searchParams.set("api_key", token);
    const headers = { Accept: "application/json", "User-Agent": "VeraCatalogBuilder/1.0" };
    if (isBearer) headers.Authorization = `Bearer ${token}`;

    for (let attempt = 0; attempt < 5; attempt++) {
      await acquireSlot();

      let res;
      try {
        res = await fetchFn(u.toString(), { headers });
      } catch (err) {
        if (attempt < 4) { await sleep(1000 * (attempt + 1)); continue; }
        throw err;
      }
      if (res.status === 404) return null;
      if (res.status === 429) {
        const retrySec = Number(res.headers.get("Retry-After")) || 2;
        const backoff = Math.min(30000, Math.max(1500, retrySec * 1000));
        nextSlotAt = Math.max(nextSlotAt, Date.now() + backoff);
        await sleep(backoff);
        continue;
      }
      if (!res.ok) {
        if (res.status >= 500 && attempt < 4) { await sleep(1000 * (attempt + 1)); continue; }
        throw new Error(`TMDB ${res.status} on ${path}`);
      }
      return res.json();
    }
    throw new Error(`TMDB exhausted retries on ${path}`);
  }

  return {
    get,
    async findByImdb(imdbId, preferredMedia = null) {
      const data = await get(`find/${encodeURIComponent(imdbId)}`, { external_source: "imdb_id" });
      if (!data) return null;
      const movies = Array.isArray(data.movie_results) ? data.movie_results : [];
      const tvs = Array.isArray(data.tv_results) ? data.tv_results : [];
      if (preferredMedia === "movie" && movies[0]) return { media: "movie", tmdbId: movies[0].id };
      if (preferredMedia === "tv" && tvs[0]) return { media: "tv", tmdbId: tvs[0].id };
      if (movies[0]) return { media: "movie", tmdbId: movies[0].id };
      if (tvs[0]) return { media: "tv", tmdbId: tvs[0].id };
      return null;
    },
    async fetchDetail(media, tmdbId) {
      const append = media === "tv"
        ? "keywords,credits,content_ratings,external_ids"
        : "keywords,credits,release_dates,external_ids";
      return get(`${media}/${tmdbId}`, { append_to_response: append });
    },
    async fetchDailyFreshIds() {
      const seen = new Map();
      const add = (media, id) => {
        if (Number.isInteger(id) && id > 0) seen.set(`${media}:${id}`, { media, tmdbId: id });
      };
      const endpoints = [
        ["trending/movie/week", "movie", 2],
        ["trending/tv/week", "tv", 2],
        ["movie/now_playing", "movie", 2],
        ["tv/on_the_air", "tv", 2],
      ];
      for (const [ep, media, pages] of endpoints) {
        for (let p = 1; p <= pages; p++) {
          const data = await get(ep, { page: p }).catch(() => null);
          for (const row of (data && Array.isArray(data.results) ? data.results : [])) {
            add(media, Number(row && row.id));
          }
        }
      }
      return [...seen.values()];
    },
    async fetchChangedIds(media, daysBack = 7, maxPages = 5) {
      const out = new Set();
      const end = new Date().toISOString().slice(0, 10);
      const start = new Date(Date.now() - daysBack * 86400000).toISOString().slice(0, 10);
      for (let p = 1; p <= maxPages; p++) {
        const data = await get(`${media}/changes`, { start_date: start, end_date: end, page: p }).catch(() => null);
        const list = data && Array.isArray(data.results) ? data.results : [];
        if (!list.length) break;
        for (const r of list) {
          if (r && Number.isInteger(r.id) && r.id > 0 && !r.adult) out.add(r.id);
        }
        if (p >= Number(data && data.total_pages || 1)) break;
      }
      return out;
    },
  };
}

/**
 * Extracts normalized metadata, Vera `TitleMetadataSpec` release info, deduplicated brands,
 * keywords, and top people from a raw TMDB detail payload.
 */
export function normalizeTmdbDetail(media, raw) {
  if (!raw || typeof raw !== "object" || !raw.id) return null;
  const isTv = media === "tv";
  const tmdbId = Number(raw.id);
  const title = String(isTv ? (raw.name || raw.original_name || "") : (raw.title || raw.original_title || "")).trim();
  if (!title) return null;

  const origTitle = String(isTv ? (raw.original_name || "") : (raw.original_title || "")).trim() || null;
  const releaseDate = String(isTv ? (raw.first_air_date || "") : (raw.release_date || "")).trim().slice(0, 10) || null;
  const year = releaseDate && /^\d{4}/.test(releaseDate) ? Number(releaseDate.slice(0, 4)) : null;
  const decade = year ? (year < 1930 ? 1900 : Math.floor(year / 10) * 10) : null;

  // Movie digital release & theatrical confirmation via Vera's proved TitleMetadataSpec helper
  let digitalDate = null;
  let theatricalConfirmed = 0;
  let status = typeof raw.status === "string" && raw.status.trim() ? raw.status.trim() : null;
  if (!isTv) {
    const rel = extractMovieRelease(raw, releaseDate);
    if (rel) {
      digitalDate = rel.onlineDate || null;
      theatricalConfirmed = rel.theatricalConfirmed ? 1 : 0;
      if (rel.status) status = rel.status;
    }
  } else if (status) {
    const low = status.toLowerCase();
    if (low === "ended") status = "ended";
    else if (low === "returning series") status = "returning";
    else if (low === "canceled" || low === "cancelled") status = "canceled";
    else if (low === "in production" || low === "planned" || low === "pilot") status = "in_production";
  }

  const runtime = isTv
    ? (Array.isArray(raw.episode_run_time) && Number(raw.episode_run_time[0]) > 0
      ? Math.floor(Number(raw.episode_run_time[0]))
      : (raw.last_episode_to_air && Number(raw.last_episode_to_air.runtime) > 0 ? Math.floor(Number(raw.last_episode_to_air.runtime)) : null))
    : (Number(raw.runtime) > 0 ? Math.floor(Number(raw.runtime)) : null);

  const genreIds = Array.isArray(raw.genres)
    ? raw.genres.map((g) => Number(g && g.id)).filter((n) => Number.isInteger(n) && n > 0)
    : (Array.isArray(raw.genre_ids) ? raw.genre_ids.map(Number).filter((n) => Number.isInteger(n) && n > 0) : []);

  const kwObj = raw.keywords && typeof raw.keywords === "object" ? raw.keywords : {};
  const kwArr = Array.isArray(kwObj.keywords) ? kwObj.keywords : (Array.isArray(kwObj.results) ? kwObj.results : []);
  const keywords = kwArr
    .filter((k) => k && Number(k.id) > 0 && k.name)
    .map((k) => ({ id: Number(k.id), name: String(k.name).trim() }));

  const ext = raw.external_ids && typeof raw.external_ids === "object" ? raw.external_ids : {};
  const rawImdb = ext.imdb_id || raw.imdb_id || null;
  const imdbId = typeof rawImdb === "string" && /^tt\d{5,12}$/.test(rawImdb.trim()) ? rawImdb.trim() : null;
  const tvdbId = Number.isInteger(Number(ext.tvdb_id)) && Number(ext.tvdb_id) > 0 ? Number(ext.tvdb_id) : null;

  const lang = typeof raw.original_language === "string" && raw.original_language.trim()
    ? raw.original_language.trim().toLowerCase() : null;
  const originCountries = Array.isArray(raw.origin_country) && raw.origin_country.length
    ? raw.origin_country
    : (Array.isArray(raw.production_countries) ? raw.production_countries.map((c) => c && c.iso_3166_1).filter(Boolean) : []);
  const country = originCountries[0] ? String(originCountries[0]).toUpperCase() : null;

  const isAnime = genreIds.includes(16) && lang === "ja";
  const { cert, ageRating } = extractCertAndAge(media, raw);

  // Deduplicated brands via Vera's proved TitleMetadataSpec.selectBrandPills (keeps up to 4 brands!)
  const rawNetworks = (Array.isArray(raw.networks) ? raw.networks : []).map((n) => ({
    id: Number(n && n.id) || 0,
    name: String((n && n.name) || "").trim(),
    country: (n && n.origin_country) || "",
    logo: (n && n.logo_path) || "",
  })).filter((x) => x.name);

  const rawCompanies = (Array.isArray(raw.production_companies) ? raw.production_companies : []).map((c) => ({
    id: Number(c && c.id) || 0,
    name: String((c && c.name) || "").trim(),
    country: (c && c.origin_country) || "",
    logo: (c && c.logo_path) || "",
  })).filter((x) => x.name);

  const brandSel = selectBrandPills(isTv ? "series" : "movie", rawNetworks, rawCompanies, {
    anime: isAnime,
    originCountries,
  });

  const primaryNet = isTv
    ? (brandSel.pills[0] || rawNetworks[0] || rawCompanies[0] || null)
    : (brandSel.pills[0] || rawCompanies[0] || null);

  // People (prefixed p:, c:, n: to eliminate TMDB cross-namespace ID collisions)
  const people = [];
  const seenPeople = new Set();
  const pushPerson = (personId, name, role, ord) => {
    const cleanName = String(name || "").trim();
    if (!personId || !cleanName) return;
    const k = `${personId}:${role}`;
    if (seenPeople.has(k)) return;
    seenPeople.add(k);
    people.push({ personId, name: cleanName, role, ord });
  };

  const creators = [];
  if (isTv && Array.isArray(raw.created_by)) {
    raw.created_by.slice(0, 3).forEach((c, idx) => {
      if (c && Number(c.id) > 0 && c.name) {
        pushPerson(`p:${c.id}`, c.name, "creator", idx);
        creators.push(String(c.name).trim());
      }
    });
  }
  const crew = raw.credits && Array.isArray(raw.credits.crew) ? raw.credits.crew : [];
  let dirOrd = 0;
  let wriOrd = 0;
  for (const c of crew) {
    if (!c || !Number(c.id) || !c.name) continue;
    if (c.job === "Director" && dirOrd < 2) {
      pushPerson(`p:${c.id}`, c.name, "director", dirOrd++);
      if (!isTv) creators.push(String(c.name).trim());
    } else if ((c.job === "Screenplay" || c.job === "Writer" || c.job === "Creator") && wriOrd < 2) {
      pushPerson(`p:${c.id}`, c.name, "writer", wriOrd++);
    }
  }
  const cast = raw.credits && Array.isArray(raw.credits.cast) ? raw.credits.cast : [];
  cast.slice(0, 3).forEach((c, idx) => {
    if (c && Number(c.id) > 0 && c.name) pushPerson(`p:${c.id}`, c.name, "cast", idx);
  });

  // Store deduplicated companies (up to 4) and networks (up to 4)
  rawNetworks.slice(0, 4).forEach((n, idx) => {
    if (n.id > 0) pushPerson(`n:${n.id}`, n.name, "network", idx);
  });
  brandSel.pills.forEach((b, idx) => {
    if (b.id > 0) {
      const isNet = rawNetworks.some((n) => n.id === b.id);
      pushPerson(`${isNet ? "n" : "c"}:${b.id}`, b.name, isNet ? "network" : "company", idx);
    }
  });
  rawCompanies.slice(0, 4).forEach((c, idx) => {
    if (c.id > 0) pushPerson(`c:${c.id}`, c.name, "company", idx);
  });

  const overview = typeof raw.overview === "string"
    ? raw.overview.replace(/\s+/g, " ").trim().slice(0, 280)
    : "";

  const collection = !isTv && raw.belongs_to_collection && Number(raw.belongs_to_collection.id) > 0
    ? { id: `tmdb_col:${raw.belongs_to_collection.id}`, name: String(raw.belongs_to_collection.name || "").trim() }
    : null;

  const tmdbR = Number(raw.vote_average) > 0 ? Math.round(Number(raw.vote_average) * 100) : null;
  const tmdbV = Number(raw.vote_count) > 0 ? Math.floor(Number(raw.vote_count)) : 0;
  const tmdbPop = Number(raw.popularity) > 0 ? Number(raw.popularity) : 0;

  return {
    media,
    tmdbId,
    imdbId,
    tvdbId,
    title,
    origTitle: origTitle && origTitle !== title ? origTitle : null,
    year,
    decade,
    releaseDate,
    digitalDate,
    theatricalConfirmed,
    runtime,
    lang,
    country,
    posterPath: typeof raw.poster_path === "string" ? raw.poster_path : null,
    backdropPath: typeof raw.backdrop_path === "string" ? raw.backdrop_path : null,
    overview,
    cert,
    ageRating,
    isAdult: !!raw.adult,
    isAnime,
    genreIds,
    keywords,
    tmdbR,
    tmdbV,
    tmdbPop,
    status,
    isMiniseries: isTv && String(raw.type || "").toLowerCase() === "miniseries",
    seasons: isTv && Number(raw.number_of_seasons) > 0 ? Math.floor(Number(raw.number_of_seasons)) : null,
    episodes: isTv && Number(raw.number_of_episodes) > 0 ? Math.floor(Number(raw.number_of_episodes)) : null,
    collection,
    net: primaryNet ? primaryNet.name : null,
    netId: primaryNet && primaryNet.id > 0 ? primaryNet.id : null,
    creators: [...new Set(creators)].slice(0, 4),
    people,
  };
}

/**
 * Loads offline TMDB fixture details (`{ "movie:550": {...}, "tv:1399": {...} }`) into cache for testing.
 */
export function seedTmdbCacheFromFixture(cache, fixturePath) {
  const data = JSON.parse(readFileSync(fixturePath, "utf8"));
  const now = Date.now();
  for (const [k, raw] of Object.entries(data || {})) {
    const [media, idStr] = k.split(":");
    const tmdbId = Number(idStr);
    if ((media !== "movie" && media !== "tv") || !Number.isInteger(tmdbId)) continue;
    const extImdb = (raw && raw.external_ids && raw.external_ids.imdb_id) || (raw && raw.imdb_id) || null;
    cache.putDetail(media, tmdbId, extImdb, raw, now);
    if (extImdb) cache.putImdbMap(extImdb, media, tmdbId, 0, now);
  }
}
