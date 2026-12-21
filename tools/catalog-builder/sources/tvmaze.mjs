// TVmaze bulk show ingester (`/shows?page=N`, free, no API key).
// Contributes TVmaze rating (voteless), status normalization, network/webChannel, genres, and external IDs.

import { readFileSync } from "node:fs";

export const TVMAZE_SHOWS_URL = "https://api.tvmaze.com/shows";

export function normalizeTvStatus(raw) {
  const s = String(raw || "").toLowerCase().trim();
  if (!s) return null;
  if (s === "ended") return "ended";
  if (s === "running" || s === "returning series") return "returning";
  if (s === "canceled" || s === "cancelled") return "canceled";
  if (s === "in development" || s === "in production" || s === "planned" || s === "to be determined") return "in_production";
  return null;
}

async function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

/**
 * Loads TVmaze bulk show index (from live API pages or local fixture JSON array).
 * Returns `{ byImdb: Map<string, object>, byTvdb: Map<number, object> }`.
 */
export async function loadTvmazeData({
  fixturePath = null,
  maxPages = 350,
  delayMs = 120,
  fetchFn = globalThis.fetch,
} = {}) {
  const byImdb = new Map();
  const byTvdb = new Map();

  const ingestShow = (s) => {
    if (!s || typeof s !== "object" || !s.id) return;
    const ext = s.externals && typeof s.externals === "object" ? s.externals : {};
    const imdbId = typeof ext.imdb === "string" && /^tt\d{5,12}$/.test(ext.imdb.trim()) ? ext.imdb.trim() : null;
    const tvdbId = Number.isInteger(Number(ext.thetvdb)) && Number(ext.thetvdb) > 0 ? Number(ext.thetvdb) : null;
    if (!imdbId && !tvdbId) return;

    const avg = s.rating && Number.isFinite(Number(s.rating.average)) && Number(s.rating.average) > 0
      ? Math.round(Number(s.rating.average) * 100) : null;
    const netName = (s.network && s.network.name) || (s.webChannel && s.webChannel.name) || null;
    const rec = {
      tvmazeId: Number(s.id),
      imdbId,
      tvdbId,
      status: normalizeTvStatus(s.status),
      runtime: Number(s.averageRuntime || s.runtime) > 0 ? Math.floor(Number(s.averageRuntime || s.runtime)) : null,
      genres: Array.isArray(s.genres) ? s.genres.filter(Boolean) : [],
      tvmazeR: avg,
      network: netName ? String(netName).trim() : null,
    };
    if (imdbId) byImdb.set(imdbId, rec);
    if (tvdbId) byTvdb.set(tvdbId, rec);
  };

  if (fixturePath) {
    const arr = JSON.parse(readFileSync(fixturePath, "utf8"));
    for (const s of Array.isArray(arr) ? arr : []) ingestShow(s);
    return { byImdb, byTvdb };
  }

  for (let page = 0; page < maxPages; page++) {
    let res;
    for (let attempt = 0; attempt < 4; attempt++) {
      res = await fetchFn(`${TVMAZE_SHOWS_URL}?page=${page}`, {
        headers: { "User-Agent": "VeraCatalogBuilder/1.0" },
      });
      if (res.status === 404) return { byImdb, byTvdb };
      if (res.status === 429) { await sleep(5000 * (attempt + 1)); continue; }
      if (res.ok) break;
      await sleep(1500 * (attempt + 1));
    }
    if (!res || !res.ok) break;
    const list = await res.json();
    if (!Array.isArray(list) || !list.length) break;
    for (const s of list) ingestShow(s);
    if (delayMs > 0) await sleep(delayMs);
  }

  return { byImdb, byTvdb };
}
