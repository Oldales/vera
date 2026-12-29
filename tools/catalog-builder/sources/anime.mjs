// AniList GraphQL bulk ingester + `Fribb/anime-lists` ID mapper & season-to-parent rollup.
// Uses `rollupAnimeSeasons()` from `tools/catalog-shared/scoring.mjs` (1:1 with CatalogScoringSpec.lean).

import { readFileSync } from "node:fs";
import { rollupAnimeSeasons } from "../../catalog-shared/scoring.mjs";
import { downloadSource } from "./download.mjs";

export const FRIBB_URL = "https://raw.githubusercontent.com/Fribb/anime-lists/master/anime-list-full.json";
export const ANILIST_URL = "https://graphql.anilist.co";

const ANILIST_IDS_QUERY = `
query ($ids: [Int]) {
  Page(page: 1, perPage: 50) {
    media(id_in: $ids, type: ANIME) {
      id
      idMal
      format
      source
      meanScore
      popularity
      isAdult
      genres
      tags { name rank isMediaSpoiler }
      studios(isMain: true) { nodes { name } }
      relations {
        edges {
          relationType
          node { id type format }
        }
      }
    }
  }
}
`;

const ANILIST_MAL_IDS_QUERY = `
query ($ids: [Int]) {
  Page(page: 1, perPage: 50) {
    media(idMal_in: $ids, type: ANIME) {
      id
      idMal
      format
      source
      meanScore
      popularity
      isAdult
      genres
      tags { name rank isMediaSpoiler }
      studios(isMain: true) { nodes { name } }
      relations {
        edges {
          relationType
          node { id type format }
        }
      }
    }
  }
}
`;

const ANILIST_PAGE_QUERY = `
query ($page: Int, $perPage: Int) {
  Page(page: $page, perPage: $perPage) {
    pageInfo { hasNextPage currentPage }
    media(type: ANIME, sort: POPULARITY_DESC) {
      id
      idMal
      format
      source
      meanScore
      popularity
      isAdult
      genres
      tags { name rank isMediaSpoiler }
      studios(isMain: true) { nodes { name } }
      relations {
        edges {
          relationType
          node { id type format }
        }
      }
    }
  }
}
`;

function mediaKindFromFribbType(rawType) {
  const t = String(rawType || "").toUpperCase().trim();
  if (t === "MOVIE") return "movie";
  if (t === "TV" || t === "ONA" || t === "OVA" || t === "SPECIAL") return "tv";
  return null;
}

function mediaKindFromAnilistFormat(fmt) {
  const f = String(fmt || "").toUpperCase().trim();
  if (f === "MOVIE") return "movie";
  if (f === "TV" || f === "TV_SHORT" || f === "ONA" || f === "OVA" || f === "SPECIAL") return "tv";
  return null;
}

const REL_MAP = Object.freeze({
  PREQUEL: "prequel",
  SEQUEL: "sequel",
  SPIN_OFF: "spin_off",
  SIDE_STORY: "side_story",
});

// Extended relation map for canonical franchise unification (kept separate from D1 `title_relations`
// so existing D1 `title_relations` CHECK constraints stay untouched; note unified `collection_id` still
// participates in follow-up checks). Intentionally omits `PARENT` so multi-parent crossovers
// (e.g., Lupin III vs. Detective Conan, Cyborg 009 vs. Devilman) never bridge separate franchises.
const FRANCHISE_REL_MAP = Object.freeze({
  ...REL_MAP,
  ALTERNATIVE: "alternative",
  SUMMARY: "summary",
});
const D1_REL_SET = new Set(Object.values(REL_MAP));
// Strong direct franchise links safe to bridge across a 1-hop unmapped AniList node (such as
// Arise Border 1 = AniList 17187 missing from Fribb); excludes `spin_off`/`side_story` so unmapped
// crossover specials pointed to by two unrelated franchises can never merge them.
const UNMAPPED_BRIDGE_RELS = new Set(["prequel", "sequel", "alternative", "summary"]);

function extractFribbImdbId(raw) {
  const cand = Array.isArray(raw) ? raw[0] : raw;
  return typeof cand === "string" && /^tt\d{5,12}$/.test(cand.trim()) ? cand.trim() : null;
}

function extractFribbTmdbId(raw, media) {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    const val = raw[media];
    const first = Array.isArray(val) ? val[0] : val;
    const n = Number(first);
    return Number.isInteger(n) && n > 0 ? n : null;
  }
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : null;
}

function extractFribbInt(raw) {
  const first = Array.isArray(raw) ? raw[0] : raw;
  const n = Number(first);
  return Number.isInteger(n) && n > 0 ? n : null;
}

/**
 * Loads `Fribb/anime-lists` JSON (from URL or local fixture file) and builds a media-validated
 * index keyed by `anilistId`. Handles both current Fribb object/array fields
 * (`imdb_id: ["tt..."]`, `themoviedb_id: { tv: 1429 } | { movie: [129] }`, `tvdb_id`)
 * and legacy scalar fields (`imdb_id: "tt..."`, `themoviedb_id: 1429`, `thetvdb_id`).
 */
export async function loadFribbAnimeMap(source = FRIBB_URL, download = {}) {
  let raw;
  if (/^https?:\/\//i.test(source)) {
    raw = await downloadSource(source, { ...download, label: "Fribb anime-lists", read: (res) => res.json() });
  } else {
    raw = JSON.parse(readFileSync(source, "utf8"));
  }

  const byAnilistId = new Map();
  const byMalId = new Map();
  const forceImdbIds = new Set();
  const normalGroupKeys = new Set();
  const normalImdbIds = new Set();
  const malOnlyCandidates = [];

  for (const row of Array.isArray(raw) ? raw : []) {
    if (!row || typeof row !== "object") continue;
    const media = mediaKindFromFribbType(row.type);
    if (!media) continue;
    const imdbId = extractFribbImdbId(row.imdb_id);
    const tmdbId = extractFribbTmdbId(row.themoviedb_id, media);
    if (!imdbId && !tmdbId) continue;
    const tvdbId = extractFribbInt(row.tvdb_id ?? row.thetvdb_id);
    const malId = extractFribbInt(row.mal_id);
    const alId = Number(row.anilist_id);
    const key = tmdbId ? `${media}:tmdb:${tmdbId}` : `${media}:imdb:${imdbId}`;
    if (Number.isInteger(alId) && alId > 0) {
      byAnilistId.set(alId, { anilistId: alId, media, imdbId, tmdbId, tvdbId, malId });
      normalGroupKeys.add(key);
      if (imdbId) {
        normalImdbIds.add(imdbId);
        forceImdbIds.add(imdbId);
      }
    } else if (malId) {
      // Rows stripped of anilist_id by Fribb (e.g. AniList isAdult=true titles) stay indexed by mal_id
      // so D1 intentionally ingests & flags them (hidden by default unless includeAdult=1).
      malOnlyCandidates.push({ key, entry: { anilistId: null, media, imdbId, tmdbId, tvdbId, malId } });
    }
  }

  // Never let a mal_id-only OVA/special merge into or overwrite a parent series that already has normal anilist_id seasons
  // (whether matched by group key or sharing an IMDb ID with a normal TMDB-keyed group).
  for (const { key, entry } of malOnlyCandidates) {
    if (normalGroupKeys.has(key)) continue;
    if (entry.imdbId && normalImdbIds.has(entry.imdbId)) continue;
    byMalId.set(entry.malId, entry);
    if (entry.imdbId) forceImdbIds.add(entry.imdbId);
  }

  return { byAnilistId, byMalId, forceImdbIds };
}

async function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

/**
 * Fetches anime metadata from AniList GraphQL (or reads a local fixture JSON array of media nodes).
 * When `anilistIds` is supplied (from `Fribb/anime-lists`), batches 50 IDs per `page: 1` `id_in`
 * query so we cover 100% of mapped anime and NEVER hit AniList's `page <= 100` hard cap (HTTP 400).
 */
export async function fetchAnilistMedia({
  fixturePath = null,
  anilistIds = null,
  malIds = null,
  maxPages = 100,
  minPopularity = 500,
  delayMs = 2100,
  minRetryDelayMs = 5000,
  requireComplete = false,
  fetchFn = globalThis.fetch,
} = {}) {
  if (fixturePath) {
    const parsed = JSON.parse(readFileSync(fixturePath, "utf8"));
    return Array.isArray(parsed) ? parsed : [];
  }

  const postQuery = async (query, variables, label) => {
    let data = null;
    for (let attempt = 0; attempt < 4; attempt++) {
      const res = await fetchFn(ANILIST_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
          "User-Agent": "VeraCatalogBuilder/1.0",
        },
        body: JSON.stringify({ query, variables }),
      });
      if (res.status === 429) {
        const retrySec = Number(res.headers.get("Retry-After")) || 60;
        await sleep(Math.min(90000, Math.max(minRetryDelayMs, retrySec * 1000)));
        continue;
      }
      if (!res.ok) {
        if (res.status >= 500 && attempt < 3) { await sleep(3000 * (attempt + 1)); continue; }
        throw new Error(`AniList HTTP ${res.status} on ${label}`);
      }
      data = await res.json();
      break;
    }
    if (!data) {
      throw new Error(`AniList exhausted retries (rate-limited) on ${label}`);
    }
    if (Array.isArray(data.errors) && data.errors.length) {
      const msg = data.errors.map((e) => (e && e.message) || "GraphQL error").join("; ");
      throw new Error(`AniList GraphQL error on ${label}: ${msg}`);
    }
    return data;
  };

  const out = [];

  // Preferred path: batch by exact Fribb-mapped AniList IDs (`id_in`) and/or MAL IDs (`idMal_in`)
  // (`page: 1`, 50/batch, zero page-100 cap!), deduplicating returned nodes by AniList `item.id`.
  const cleanAlIds = Array.isArray(anilistIds)
    ? [...new Set(anilistIds.map(Number).filter((n) => Number.isInteger(n) && n > 0))]
    : [];
  const cleanMalIds = Array.isArray(malIds)
    ? [...new Set(malIds.map(Number).filter((n) => Number.isInteger(n) && n > 0))]
    : [];
  if (cleanAlIds.length || cleanMalIds.length) {
    const seenIds = new Set();
    const fetchBatches = async (ids, query, kind) => {
      const totalBatches = Math.ceil(ids.length / 50);
      console.error(`[catalog-builder] AniList ${kind} fetch: ${ids.length} ids in ${totalBatches} batches`);
      for (let i = 0; i < ids.length; i += 50) {
        const batchNum = Math.floor(i / 50) + 1;
        const batch = ids.slice(i, i + 50);
        const data = await postQuery(query, { ids: batch }, `${kind} batch ${batchNum}/${totalBatches}`);
        const list = (data.data && data.data.Page && Array.isArray(data.data.Page.media)) ? data.data.Page.media : [];
        for (const item of list) {
          if (!item || !item.id) continue;
          const nid = Number(item.id);
          if (seenIds.has(nid)) continue;
          seenIds.add(nid);
          out.push(item);
        }
        if (batchNum % 25 === 0 || batchNum === totalBatches) {
          console.error(`[catalog-builder] AniList ${kind} progress ${batchNum}/${totalBatches} (fetched=${out.length})`);
        }
        if (i + 50 < ids.length && delayMs > 0) await sleep(delayMs);
      }
    };
    if (cleanAlIds.length) await fetchBatches(cleanAlIds, ANILIST_IDS_QUERY, "id_in");
    if (cleanAlIds.length && cleanMalIds.length && delayMs > 0) await sleep(delayMs);
    if (cleanMalIds.length) await fetchBatches(cleanMalIds, ANILIST_MAL_IDS_QUERY, "idMal_in");
    return out;
  }

  // Fallback paginated path (respects AniList's page <= 100 hard cap)
  const safeMaxPages = Math.min(100, Math.max(1, Number(maxPages) || 100));
  for (let page = 1; page <= safeMaxPages; page++) {
    const data = await postQuery(ANILIST_PAGE_QUERY, { page, perPage: 50 }, `page ${page}`);
    const pageObj = data.data && data.data.Page;
    const list = (pageObj && Array.isArray(pageObj.media)) ? pageObj.media : [];
    if (!list.length) break;

    let hitFloor = false;
    for (const item of list) {
      if (!item || !item.id) continue;
      if (Number(item.popularity || 0) < minPopularity) { hitFloor = true; break; }
      out.push(item);
    }
    const hasNext = !!(pageObj && pageObj.pageInfo && pageObj.pageInfo.hasNextPage);
    if (hitFloor || !hasNext) break;
    if (page === safeMaxPages && requireComplete) {
      throw new Error(`AniList crawl hit maxPages (${safeMaxPages}) before reaching popularity floor (${minPopularity})`);
    }
    if (page < safeMaxPages && delayMs > 0) await sleep(delayMs);
  }
  return out;
}

/**
 * Rolls up AniList season entries onto canonical `(media, tmdbId)` / `imdbId` parents,
 * verifying format compatibility so movies never roll into TV series.
 */
export function buildAnimeRollups(anilistMedia, fribbByAnilistId, fribbByMalId = null) {
  const groups = new Map(); // canonicalKey -> { media, tmdbId, imdbId, tvdbId, malId, seasons: [], rawRelations: [] }
  const alIdToGroupKey = new Map();
  const fribbByNodeId = new Map();

  // Track group keys and IMDb IDs owned by normal anilist_id-mapped entries so a mal_id-only fallback
  // (e.g. an adult OVA/special folded under a mainstream series's TMDB or IMDb ID) never contaminates a normal parent.
  const normalAlGroupKeys = new Set();
  const normalAlImdbIds = new Set();
  if (fribbByAnilistId) {
    for (const map of fribbByAnilistId.values()) {
      if (!map || !map.media || (!map.tmdbId && !map.imdbId)) continue;
      normalAlGroupKeys.add(map.tmdbId ? `${map.media}:tmdb:${map.tmdbId}` : `${map.media}:imdb:${map.imdbId}`);
      if (map.imdbId) normalAlImdbIds.add(map.imdbId);
    }
  }

  const lookupFribb = (node) => {
    if (!node) return null;
    const byAl = fribbByAnilistId ? fribbByAnilistId.get(Number(node.id)) : null;
    if (byAl) return byAl;
    const malId = Number(node.idMal);
    if (fribbByMalId && Number.isInteger(malId) && malId > 0) {
      const cand = fribbByMalId.get(malId) || null;
      if (!cand) return null;
      const candKey = cand.tmdbId ? `${cand.media}:tmdb:${cand.tmdbId}` : `${cand.media}:imdb:${cand.imdbId}`;
      if (normalAlGroupKeys.has(candKey)) return null;
      if (cand.imdbId && normalAlImdbIds.has(cand.imdbId)) return null;
      return cand;
    }
    return null;
  };

  // Collect per-node `PARENT` and intra-group relation targets before group rollup so we can detect:
  // (a) multi-parent crossovers (e.g., Lupin III vs. Detective Conan = 6115, Cyborg 009 vs. Devilman = 21231)
  // (b) Fribb mis-filed foreign specials (e.g., AniList 8097 "Lupin: The Last Job" folded into Detective Conan's
  //     tv:30983 while its PARENT is Lupin 1412 and it shares zero edges with any season inside tv:30983).
  const rawParentTargetsByAlId = new Map(); // alId -> Set<parentAlId>
  const rawAllTargetsByAlId = new Map(); // alId -> Set<targetAlId>
  const nodeIdsByGroupKey = new Map(); // groupKey -> Set<alId>
  for (const node of Array.isArray(anilistMedia) ? anilistMedia : []) {
    if (!node || !node.id) continue;
    const nodeId = Number(node.id);
    const edges = node.relations && Array.isArray(node.relations.edges) ? node.relations.edges : [];
    const pTargets = new Set();
    const allTargets = new Set();
    for (const e of edges) {
      const tid = e && e.node && e.node.type === "ANIME" ? Number(e.node.id) : 0;
      if (!(tid > 0)) continue;
      if (e.relationType === "PARENT") {
        pTargets.add(tid);
        allTargets.add(tid);
      } else if (FRANCHISE_REL_MAP[e.relationType]) {
        allTargets.add(tid);
      }
    }
    if (pTargets.size > 0) rawParentTargetsByAlId.set(nodeId, pTargets);
    if (allTargets.size > 0) rawAllTargetsByAlId.set(nodeId, allTargets);

    const map = lookupFribb(node);
    if (!map) continue;
    fribbByNodeId.set(nodeId, map);
    const alMedia = mediaKindFromAnilistFormat(node.format);
    if (!alMedia || alMedia !== map.media) continue; // strict format match!
    const key = map.tmdbId ? `${map.media}:tmdb:${map.tmdbId}` : `${map.media}:imdb:${map.imdbId}`;
    alIdToGroupKey.set(nodeId, key);
    if (!nodeIdsByGroupKey.has(key)) nodeIdsByGroupKey.set(key, new Set());
    nodeIdsByGroupKey.get(key).add(nodeId);
  }

  // Flag nodes isolated from cross-group `franchiseRelations`:
  // 1. Multi-parent crossover nodes (`>= 2` distinct PARENT target groups).
  // 2. Foreign-folded nodes: inside a multi-entry group (`size >= 2`), has PARENT target(s) pointing
  //    exclusively to OTHER group(s), shares zero edges (in either direction) with any sibling node
  //    in its own folded group, AND has a Fribb IMDb ID that differs from every sibling's IMDb ID
  //    (catches Fribb mis-filings like 8097 tt1577867 inside Conan tt0131179 while keeping valid
  //    multi-season spin-offs whose seasons share the same IMDb ID, such as Muv-Luv Alternative:
  //    Total Eclipse and Nijiyon Animation).
  const crossoverAlIds = new Set();
  for (const [nodeId, pTargets] of rawParentTargetsByAlId.entries()) {
    const distinctParents = new Set();
    for (const pid of pTargets) {
      distinctParents.add(alIdToGroupKey.get(pid) || `unmapped:${pid}`);
    }
    if (distinctParents.size >= 2) {
      crossoverAlIds.add(nodeId);
      continue;
    }
    const ownKey = alIdToGroupKey.get(nodeId);
    const siblings = ownKey ? nodeIdsByGroupKey.get(ownKey) : null;
    const ownImdb = (fribbByNodeId.get(nodeId) || {}).imdbId || null;
    if (ownKey && siblings && siblings.size >= 2 && ownImdb && !distinctParents.has(ownKey)) {
      const ownTargets = rawAllTargetsByAlId.get(nodeId);
      let linkedOrSharedImdb = false;
      for (const sibId of siblings) {
        if (sibId === nodeId) continue;
        const sibImdb = (fribbByNodeId.get(sibId) || {}).imdbId || null;
        if (sibImdb && sibImdb === ownImdb) { linkedOrSharedImdb = true; break; }
        if (ownTargets && ownTargets.has(sibId)) { linkedOrSharedImdb = true; break; }
        const sibTargets = rawAllTargetsByAlId.get(sibId);
        if (sibTargets && sibTargets.has(nodeId)) { linkedOrSharedImdb = true; break; }
      }
      if (!linkedOrSharedImdb) crossoverAlIds.add(nodeId);
    }
  }

  for (const node of Array.isArray(anilistMedia) ? anilistMedia : []) {
    if (!node || !node.id) continue;
    const nodeId = Number(node.id);
    const map = lookupFribb(node);
    if (!map) continue;
    const alMedia = mediaKindFromAnilistFormat(node.format);
    if (!alMedia || alMedia !== map.media) continue; // strict format match!

    const key = alIdToGroupKey.get(nodeId);
    if (!key) continue;

    let grp = groups.get(key);
    if (!grp) {
      grp = {
        key,
        media: map.media,
        tmdbId: map.tmdbId || null,
        imdbId: map.imdbId || null,
        tvdbId: map.tvdbId || null,
        malId: map.malId || (Number(node.idMal) > 0 ? Number(node.idMal) : null),
        seasons: [],
        rawRelations: [],
        extraImdbIds: new Set(),
      };
      groups.set(key, grp);
    } else {
      if (!grp.imdbId && map.imdbId) grp.imdbId = map.imdbId;
      if (!grp.tmdbId && map.tmdbId) grp.tmdbId = map.tmdbId;
      if (!grp.tvdbId && map.tvdbId) grp.tvdbId = map.tvdbId;
      if (!grp.malId && map.malId) grp.malId = map.malId;
    }
    // Preserve non-crossover secondary IMDb IDs folded into a parent TV group by Fribb
    // (e.g., SAC OVAs/movies like Solid State Society tt0856797 folded under SAC tv:1095)
    // so `franchiseRelations` can link them when TMDB catalogs them as standalone movies.
    if (!crossoverAlIds.has(nodeId) && map.imdbId && map.imdbId !== grp.imdbId) {
      grp.extraImdbIds.add(map.imdbId);
    }

    grp.seasons.push({
      id: nodeId,
      source: node.source || null,
      scoreMilli: Number(node.meanScore) > 0 ? Math.round(Number(node.meanScore) * 10) : 0,
      votes: Math.max(0, Math.floor(Number(node.popularity) || 0)),
      isAdult: !!node.isAdult,
      genres: Array.isArray(node.genres) ? node.genres : [],
      tags: Array.isArray(node.tags) ? node.tags.map((t) => ({
        name: t && t.name,
        rank: Number(t && t.rank) || 0,
        isSpoiler: !!(t && (t.isMediaSpoiler || t.isSpoiler)),
      })) : [],
      studios: node.studios && Array.isArray(node.studios.nodes)
        ? node.studios.nodes.map((s) => s && s.name).filter(Boolean) : [],
    });

    const edges = node.relations && Array.isArray(node.relations.edges) ? node.relations.edges : [];
    for (const e of edges) {
      const relType = e && e.relationType;
      const targetId = e && e.node && e.node.type === "ANIME" ? Number(e.node.id) : 0;
      if (!(targetId > 0)) continue;
      const rel = FRANCHISE_REL_MAP[relType];
      if (rel) grp.rawRelations.push({ rel, sourceAlId: nodeId, targetAlId: targetId });
    }
  }

  // Track unmapped non-crossover AniList IDs referenced via strong franchise links
  // (`PREQUEL`/`SEQUEL`/`ALTERNATIVE`/`SUMMARY`) so an unmapped bridge node (e.g., Arise Border 1 =
  // AniList 17187 missing from Fribb) still connects its mapped neighbors in `franchiseRelations`
  // without bridging crossover `SPIN_OFF`/`SIDE_STORY` stubs.
  const unmappedBridgeGroups = new Map(); // unmappedAlId -> Set<groupKey>
  for (const grp of groups.values()) {
    for (const r of grp.rawRelations) {
      if (crossoverAlIds.has(r.sourceAlId) || crossoverAlIds.has(r.targetAlId)) continue;
      if (!UNMAPPED_BRIDGE_RELS.has(r.rel)) continue;
      if (alIdToGroupKey.has(r.targetAlId)) continue;
      if (!unmappedBridgeGroups.has(r.targetAlId)) unmappedBridgeGroups.set(r.targetAlId, new Set());
      unmappedBridgeGroups.get(r.targetAlId).add(grp.key);
    }
  }

  const pureCrossoverGroups = new Set();
  for (const grp of groups.values()) {
    if (grp.seasons.length > 0 && grp.seasons.every((s) => crossoverAlIds.has(s.id))) {
      pureCrossoverGroups.add(grp.key);
    }
  }

  const byTmdb = new Map(); // "movie:<id>" | "tv:<id>" -> rolled-up anime object
  const byImdb = new Map(); // "tt..." -> rolled-up anime object (legacy/test lookup)
  const byMediaImdb = new Map(); // "movie:tt..." | "tv:tt..." -> rolled-up anime object (avoids cross-media IMDb collisions)

  for (const grp of groups.values()) {
    const rolled = rollupAnimeSeasons(grp.seasons);
    // Deduplicate cross-parent relations (skip intra-series season-to-season links!)
    const relations = [];
    const franchiseRelations = [];
    const seenD1 = new Set();
    const seenFr = new Set();
    const grpIsPureCrossover = pureCrossoverGroups.has(grp.key);
    for (const r of grp.rawRelations) {
      const targetKey = alIdToGroupKey.get(r.targetAlId);
      if (!targetKey || targetKey === grp.key) continue;
      const targetGrp = groups.get(targetKey);
      if (!targetGrp) continue;
      const entry = {
        rel: r.rel,
        targetMedia: targetGrp.media,
        targetTmdbId: targetGrp.tmdbId,
        targetImdbId: targetGrp.imdbId,
      };
      if (D1_REL_SET.has(r.rel)) {
        const dk = `${r.rel}:${targetKey}`;
        if (!seenD1.has(dk)) {
          seenD1.add(dk);
          relations.push(entry);
        }
      }
      // Block franchise edges involving a crossover node unless BOTH groups are pure crossover groups
      // (prevents a crossover folded into one parent like AniList 6115 inside Detective Conan from
      // linking Detective Conan to Lupin III or to Lupin vs. Conan: The Movie).
      const targetIsPureCrossover = pureCrossoverGroups.has(targetKey);
      if (crossoverAlIds.has(r.sourceAlId) && !grpIsPureCrossover) continue;
      if (crossoverAlIds.has(r.targetAlId) && !targetIsPureCrossover) continue;
      if (grpIsPureCrossover !== targetIsPureCrossover) continue;
      const fk = `${r.rel}:${targetKey}`;
      if (!seenFr.has(fk)) {
        seenFr.add(fk);
        franchiseRelations.push(entry);
      }
    }

    // Link non-crossover secondary IMDb IDs folded into this group (e.g., SAC compilation films/OVAs)
    for (const extraImdb of grp.extraImdbIds) {
      const fk = `extra:${extraImdb}`;
      if (seenFr.has(fk)) continue;
      seenFr.add(fk);
      franchiseRelations.push({
        rel: "summary",
        targetMedia: null,
        targetTmdbId: null,
        targetImdbId: extraImdb,
      });
    }

    // Add 1-hop bridged edges through unmapped strong-link nodes (e.g., Arise Border 1 = AniList 17187)
    for (const r of grp.rawRelations) {
      if (crossoverAlIds.has(r.sourceAlId) || crossoverAlIds.has(r.targetAlId)) continue;
      if (!UNMAPPED_BRIDGE_RELS.has(r.rel)) continue;
      if (alIdToGroupKey.has(r.targetAlId)) continue;
      const peers = unmappedBridgeGroups.get(r.targetAlId);
      if (!peers || peers.size < 2 || peers.size > 12) continue;
      for (const peerKey of peers) {
        if (peerKey === grp.key) continue;
        const peerGrp = groups.get(peerKey);
        if (!peerGrp) continue;
        const fk = `bridge:${peerKey}`;
        if (seenFr.has(fk)) continue;
        seenFr.add(fk);
        franchiseRelations.push({
          rel: "alternative",
          targetMedia: peerGrp.media,
          targetTmdbId: peerGrp.tmdbId,
          targetImdbId: peerGrp.imdbId,
        });
      }
    }

    // Cross-group `PARENT` targets (which live AniList follows even though `franchiseRelations` doesn't link them):
    // checked in `buildCanonicalFranchises` so a side-story film whose parent is missing from the catalog or locked
    // into a TVDB list that omits the film is marked unresolved rather than settled.
    const parentRelations = [];
    const seenParent = new Set();
    let hasDroppedCrossoverEdge = false;
    for (const r of grp.rawRelations) {
      const targetKey = alIdToGroupKey.get(r.targetAlId);
      if (!targetKey || targetKey === grp.key) continue;
      const targetIsPureCrossover = pureCrossoverGroups.has(targetKey);
      if ((crossoverAlIds.has(r.sourceAlId) && !grpIsPureCrossover) ||
          (crossoverAlIds.has(r.targetAlId) && !targetIsPureCrossover) ||
          grpIsPureCrossover !== targetIsPureCrossover) {
        hasDroppedCrossoverEdge = true;
      }
    }
    for (const s of grp.seasons) {
      for (const pid of rawParentTargetsByAlId.get(s.id) || []) {
        const targetKey = alIdToGroupKey.get(pid);
        if (!targetKey || targetKey === grp.key) continue;
        const targetGrp = groups.get(targetKey);
        if (!targetGrp || seenParent.has(targetKey)) continue;
        seenParent.add(targetKey);
        parentRelations.push({
          rel: "parent",
          targetMedia: targetGrp.media,
          targetTmdbId: targetGrp.tmdbId,
          targetImdbId: targetGrp.imdbId,
        });
      }
    }

    // Any collection or `PARENT` edge to an unmapped AniList entry, or any crossover title/edge that the builder
    // intentionally skipped while live AniList may still follow, leaves this title unresolved.
    const isUnmappedTarget = (targetAlId) => !alIdToGroupKey.has(targetAlId);
    const hasUnresolvedAnimeRelation = grpIsPureCrossover
      || hasDroppedCrossoverEdge
      || grp.rawRelations.some((r) => isUnmappedTarget(r.targetAlId))
      || grp.seasons.some((s) => [...(rawParentTargetsByAlId.get(s.id) || [])].some(isUnmappedTarget));

    const firstSourceSeason = grp.seasons.find((s) => s.source);
    const record = {
      media: grp.media,
      tmdbId: grp.tmdbId,
      imdbId: grp.imdbId,
      tvdbId: grp.tvdbId,
      malId: grp.malId,
      source: firstSourceSeason ? firstSourceSeason.source : null,
      ...rolled,
      relations,
      franchiseRelations,
      parentRelations,
      hasUnresolvedAnimeRelation,
    };

    if (grp.tmdbId) byTmdb.set(`${grp.media}:${grp.tmdbId}`, record);
    if (grp.imdbId) {
      byMediaImdb.set(`${grp.media}:${grp.imdbId}`, record);
      if (!byImdb.has(grp.imdbId)) byImdb.set(grp.imdbId, record);
    }
  }

  return { byTmdb, byImdb, byMediaImdb };
}
