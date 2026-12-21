// Vera Layer 2 Wikidata SPARQL Awards Ingester + Source-Material Inference (`tools/catalog-builder/sources/wikidata.mjs`)
// Free, zero-API-key bulk SPARQL queries keyed by IMDb ID (`wdt:P345`) populate the 11 frozen
// `AWARDS_BITS` flags in `taxonomy.mjs` (monotone OR carry-forward; to clear an erroneous award,
// run a full rebuild without `--prev-db`).
// Canonical `source_material` (`book`, `manga`, `comic`, `video_game`, `true_story`, `play`,
// `short_story`, `original`) is derived deterministically from AniList `source` + verified TMDB
// source-material keywords (with optional fixture/carry-forward override).

import { readFileSync } from "node:fs";
import { CANONICAL_SOURCE_MATERIALS } from "../../catalog-shared/taxonomy.mjs";

export { CANONICAL_SOURCE_MATERIALS };

export const WIKIDATA_SPARQL_URL = "https://query.wikidata.org/sparql";
const USER_AGENT = "VeraCatalogBuilder/1.0 (https://github.com/Oldales/vera)";

// Empirically verified SPARQL queries against live query.wikidata.org (each completes in 0.2-8s).
export const WIKIDATA_AWARD_QUERIES = Object.freeze([
  {
    key: "oscar_winner",
    query: `SELECT DISTINCT ?imdb WHERE { { ?a wdt:P31 wd:Q19020 . ?item wdt:P166 ?a } UNION { ?item wdt:P166 wd:Q102427 } ?item wdt:P345 ?imdb . FILTER(STRSTARTS(?imdb, "tt")) }`,
  },
  {
    key: "oscar_nominee",
    query: `SELECT DISTINCT ?imdb WHERE { { ?a wdt:P31 wd:Q19020 . ?item wdt:P1411 ?a } UNION { ?item wdt:P1411 wd:Q102427 } ?item wdt:P345 ?imdb . FILTER(STRSTARTS(?imdb, "tt")) }`,
  },
  {
    key: "emmy_winner",
    query: `SELECT DISTINCT ?imdb WHERE { { ?a wdt:P31 wd:Q1044427 . ?item wdt:P166 ?a } UNION { VALUES ?a { wd:Q989438 wd:Q989447 wd:Q989453 wd:Q989439 wd:Q583972 wd:Q1285504 wd:Q1286639 wd:Q7243511 wd:Q7243507 } ?item wdt:P166 ?a } ?item wdt:P345 ?imdb . FILTER(STRSTARTS(?imdb, "tt")) }`,
  },
  {
    key: "emmy_nominee",
    query: `SELECT DISTINCT ?imdb WHERE { { ?a wdt:P31 wd:Q1044427 . ?item wdt:P1411 ?a } UNION { VALUES ?a { wd:Q989438 wd:Q989447 wd:Q989453 wd:Q989439 wd:Q583972 wd:Q1285504 wd:Q1286639 } ?item wdt:P1411 ?a } ?item wdt:P345 ?imdb . FILTER(STRSTARTS(?imdb, "tt")) }`,
  },
  {
    key: "cannes",
    query: `SELECT DISTINCT ?imdb WHERE { VALUES ?a { wd:Q179808 wd:Q844804 wd:Q739628 wd:Q646421 } ?item wdt:P166 ?a ; wdt:P345 ?imdb . FILTER(STRSTARTS(?imdb, "tt")) }`,
  },
  {
    key: "sundance",
    query: `SELECT DISTINCT ?imdb WHERE { VALUES ?a { wd:Q3774974 wd:Q124458586 wd:Q3774986 wd:Q3774969 wd:Q3774981 } ?item wdt:P166 ?a ; wdt:P345 ?imdb . FILTER(STRSTARTS(?imdb, "tt")) }`,
  },
  {
    key: "venice",
    query: `SELECT DISTINCT ?imdb WHERE { VALUES ?a { wd:Q209459 wd:Q848511 wd:Q1138032 } ?item wdt:P166 ?a ; wdt:P345 ?imdb . FILTER(STRSTARTS(?imdb, "tt")) }`,
  },
  {
    key: "berlin",
    query: `SELECT DISTINCT ?imdb WHERE { VALUES ?a { wd:Q154590 wd:Q157808 } ?item wdt:P166 ?a ; wdt:P345 ?imdb . FILTER(STRSTARTS(?imdb, "tt")) }`,
  },
  {
    key: "bafta",
    query: `SELECT DISTINCT ?imdb WHERE { { ?a wdt:P31 wd:Q732997 . ?item wdt:P166 ?a } UNION { VALUES ?a { wd:Q139184 wd:Q16985329 wd:Q41908 } ?item wdt:P166 ?a } ?item wdt:P345 ?imdb . FILTER(STRSTARTS(?imdb, "tt")) }`,
  },
  {
    // Categories are "part of" (P361) the Golden Globes, not instances of it: P31 alone found 68 titles, P31|P361 208 (2026-12-11).
    key: "golden_globe",
    query: `SELECT DISTINCT ?imdb WHERE { ?a (wdt:P31|wdt:P361) wd:Q1011547 . ?item wdt:P166 ?a ; wdt:P345 ?imdb . FILTER(STRSTARTS(?imdb, "tt")) }`,
  },
  {
    key: "anime_award",
    query: `SELECT DISTINCT ?imdb WHERE { { ?a wdt:P31 wd:Q105725170 . ?item wdt:P166 ?a } UNION { ?a wdt:P31 wd:Q547818 . ?item wdt:P166 ?a } UNION { ?item wdt:P166 wd:Q105725170 } ?item wdt:P345 ?imdb . FILTER(STRSTARTS(?imdb, "tt")) }`,
  },
]);

// Free bulk Wikidata `P8345` ("media franchise") query keyed by IMDb ID (`wdt:P345`), requiring an
// English label so unnamed Q-code nodes are excluded upstream (empirically ~4.6s for ~10.7k bindings).
export const WIKIDATA_FRANCHISE_QUERY = `SELECT DISTINCT ?imdb ?f ?label WHERE { ?item wdt:P8345 ?f ; wdt:P345 ?imdb . FILTER(STRSTARTS(?imdb, "tt")) ?f rdfs:label ?label . FILTER(LANG(?label) = "en") }`;

const ANILIST_SOURCE_MAP = Object.freeze({
  MANGA: "manga",
  LIGHT_NOVEL: "book",
  NOVEL: "book",
  VISUAL_NOVEL: "video_game",
  VIDEO_GAME: "video_game",
  GAME: "video_game",
  COMIC: "comic",
  WEB_NOVEL: "book",
  ORIGINAL: "original",
});

// TMDB keyword IDs for source material. Names and counts checked 2026-12-11 against the catalog's own TMDB
// cache (53,897 titles). The first match wins, so the more specific sources come first.
const TMDB_SOURCE_KEYWORDS = Object.freeze([
  [13141, "manga"], // based on manga (1834)
  [323477, "manga"], // based on manhwa (38)
  [41645, "video_game"], // based on video game (403)
  [222216, "video_game"], // based on visual novel (99), as AniList's VISUAL_NOVEL
  [9717, "comic"], // based on comic (674)
  [18712, "comic"], // based on graphic novel (85)
  [288474, "comic"], // based on webcomic or webtoon (156)
  [10181, "play"], // based on play or musical (432)
  [156866, "short_story"], // based on short story (177)
  [818, "book"], // based on novel or book (4061)
  [319900, "book"], // based on light novel (482), as AniList's LIGHT_NOVEL
  [246466, "book"], // based on young adult novel (184)
  [15101, "book"], // based on children's book (182)
  [318933, "book"], // based on web novel (69), as AniList's WEB_NOVEL
  [9672, "true_story"], // based on true story (1501)
  [14641, "true_story"], // based on memoir or autobiography (122)
  [5565, "true_story"], // biography (1017)
]);

/**
 * Infers normalized `source_material` deterministically from AniList `source`, TMDB keyword IDs,
 * and optional Wikidata/carried-forward value. Never returns unknown arbitrary strings.
 */
export function inferSourceMaterial({ anilistSource = null, tmdbKeywordIds = [], wikidataSource = null, prevSource = null, preferPrev = false } = {}) {
  if (anilistSource) {
    const mapped = ANILIST_SOURCE_MAP[String(anilistSource).toUpperCase().trim()];
    if (mapped) return mapped;
  }
  // A daily run without the title's AniList record must not let TMDB keywords overwrite what AniList said
  // (AniList MANGA -> "manga" would turn into TMDB's "based on novel or book" -> "book").
  if (preferPrev) {
    const kept = String(prevSource || "").toLowerCase().trim();
    if (CANONICAL_SOURCE_MATERIALS.includes(kept)) return kept;
  }
  const kwSet = new Set((Array.isArray(tmdbKeywordIds) ? tmdbKeywordIds : []).map(Number).filter((n) => n > 0));
  for (const [kwId, label] of TMDB_SOURCE_KEYWORDS) {
    if (kwSet.has(kwId)) return label;
  }
  const wd = String(wikidataSource || "").toLowerCase().trim();
  if (CANONICAL_SOURCE_MATERIALS.includes(wd)) return wd;
  const prev = String(prevSource || "").toLowerCase().trim();
  if (CANONICAL_SOURCE_MATERIALS.includes(prev)) return prev;
  return null;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function runSparqlQuery(query, fetchFn = fetch, paceMs = 1100) {
  const url = `${WIKIDATA_SPARQL_URL}?format=json&query=${encodeURIComponent(query)}`;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetchFn(url, {
        headers: {
          "User-Agent": USER_AGENT,
          Accept: "application/sparql-results+json",
        },
        signal: AbortSignal.timeout(30000),
      });
      if (res.status === 429 || res.status >= 500) {
        if (paceMs > 0) {
          const ra = Number(res.headers && res.headers.get && res.headers.get("retry-after"));
          await sleep(Number.isFinite(ra) && ra > 0 ? Math.min(30000, ra * 1000) : 2500 * (attempt + 1));
        }
        continue;
      }
      if (!res.ok) return null;
      const json = await res.json();
      return (json && json.results && Array.isArray(json.results.bindings)) ? json.results.bindings : [];
    } catch {
      if (attempt < 2 && paceMs > 0) await sleep(2000 * (attempt + 1));
    }
  }
  return null;
}

/**
 * Loads Wikidata awards keyed by IMDb ID: `Map<imdbId, Set<awardKey>>`.
 * Supports offline fixture JSON (`{ awards: { tt...: ["oscar_winner", ...] }, sources: { tt...: "book" } }`)
 * and live polite SPARQL (1 req/sec pacing; individual query timeouts degrade gracefully while
 * `mergeAwardsMask` carries forward previous awards from `prevDb`).
 */
export async function loadWikidataEnrichment({ fixturePath = null, fetchFn = fetch, paceMs = 1100 } = {}) {
  const awardsByImdb = new Map();
  const sourceByImdb = new Map();
  const franchisesByQid = new Map(); // qid -> { qid, name, imdbIds: Set<string> }

  const addAward = (imdbId, awardKey) => {
    const id = String(imdbId || "").trim();
    if (!/^tt\d{5,12}$/.test(id)) return;
    if (!awardsByImdb.has(id)) awardsByImdb.set(id, new Set());
    awardsByImdb.get(id).add(awardKey);
  };

  const addFranchiseMember = (rawQid, rawName, rawImdb) => {
    const qid = String(rawQid || "").trim().replace(/^.*\/(Q\d+)$/, "$1");
    const name = String(rawName || "").trim();
    const imdb = String(rawImdb || "").trim();
    if (!/^Q\d+$/.test(qid) || !name || /^Q\d+$/.test(name) || !/^tt\d{5,12}$/.test(imdb)) return;
    let entry = franchisesByQid.get(qid);
    if (!entry) {
      entry = { qid, name, imdbIds: new Set() };
      franchisesByQid.set(qid, entry);
    }
    entry.imdbIds.add(imdb);
  };

  if (fixturePath) {
    const data = JSON.parse(readFileSync(fixturePath, "utf8"));
    for (const [imdbId, list] of Object.entries((data && data.awards) || {})) {
      for (const a of Array.isArray(list) ? list : []) addAward(imdbId, a);
    }
    for (const [imdbId, src] of Object.entries((data && data.sources) || {})) {
      const clean = String(src || "").toLowerCase().trim();
      if (/^tt\d{5,12}$/.test(imdbId) && CANONICAL_SOURCE_MATERIALS.includes(clean)) {
        sourceByImdb.set(imdbId, clean);
      }
    }
    const rawFr = data && data.franchises;
    if (Array.isArray(rawFr)) {
      for (const f of rawFr) {
        if (!f) continue;
        for (const imdbId of Array.isArray(f.imdbIds) ? f.imdbIds : []) {
          addFranchiseMember(f.qid || f.id, f.name, imdbId);
        }
      }
    } else if (rawFr && typeof rawFr === "object") {
      for (const [qid, f] of Object.entries(rawFr)) {
        if (!f) continue;
        for (const imdbId of Array.isArray(f.imdbIds) ? f.imdbIds : []) {
          addFranchiseMember(qid, f.name, imdbId);
        }
      }
    }
    return { awardsByImdb, sourceByImdb, franchisesByQid, franchisesFailed: false, succeededQueries: WIKIDATA_AWARD_QUERIES.length, totalQueries: WIKIDATA_AWARD_QUERIES.length };
  }

  let succeededQueries = 0;
  for (let i = 0; i < WIKIDATA_AWARD_QUERIES.length; i++) {
    const { key, query } = WIKIDATA_AWARD_QUERIES[i];
    const bindings = await runSparqlQuery(query, fetchFn, paceMs);
    if (bindings) {
      succeededQueries++;
      for (const b of bindings) {
        const imdb = b && b.imdb && b.imdb.value;
        if (imdb) addAward(imdb, key);
      }
    } else {
      console.error(`[catalog-builder] Wikidata SPARQL skipped/timed out for ${key} (carrying forward prior awards)`);
    }
    if (paceMs > 0 && i + 1 < WIKIDATA_AWARD_QUERIES.length) await sleep(paceMs);
  }

  // Note: Oscar winners are implicitly also nominees; Emmy winners implicitly nominees
  for (const [, set] of awardsByImdb.entries()) {
    if (set.has("oscar_winner")) set.add("oscar_nominee");
    if (set.has("emmy_winner")) set.add("emmy_nominee");
  }

  // Load Wikidata `P8345` media franchises (best-effort; reports `franchisesFailed` on null OR empty live
  // reply so build.mjs preserves prior `wd:` franchises instead of wiping R2/D1 on a transient outage)
  if (paceMs > 0) await sleep(paceMs);
  const frBindings = await runSparqlQuery(WIKIDATA_FRANCHISE_QUERY, fetchFn, paceMs);
  if (frBindings) {
    for (const b of frBindings) {
      addFranchiseMember(b && b.f && b.f.value, b && b.label && b.label.value, b && b.imdb && b.imdb.value);
    }
  } else {
    console.error("[catalog-builder] Wikidata SPARQL skipped/timed out for P8345 franchises");
  }
  const franchisesFailed = frBindings === null || franchisesByQid.size === 0;

  console.error(`[catalog-builder] Wikidata loaded: ${awardsByImdb.size} titled IMDb awards (${succeededQueries}/${WIKIDATA_AWARD_QUERIES.length} queries ok), ${franchisesByQid.size} P8345 franchises${franchisesFailed ? " (FAILED)" : ""}`);
  return { awardsByImdb, sourceByImdb, franchisesByQid, franchisesFailed, succeededQueries, totalQueries: WIKIDATA_AWARD_QUERIES.length };
}
