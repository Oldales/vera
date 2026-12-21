// Vera Layer 2 Precomputed Cross-DB Neighbor Graph (`tools/catalog-builder/neighbors.mjs`)
// 1:1 implementation of `vera/proofs/CatalogNeighborSpec.lean`.
// Builds an IDF-weighted inverted index over multi-DB subgenres, TMDB/AniList/TVmaze tags,
// directors/creators, focused studios/networks, and cast, computing top-K deterministic
// cross-DB neighbors for every title in O(N) time with zero external API calls.

import { decodeGenreMask } from "../catalog-shared/taxonomy.mjs";

export const MIN_NEIGHBOR_SIM = 120;
export const MAX_NEIGHBORS_K = 18;
const MAX_POSTING_LIST = 500;
const MAX_FEATURE_DF_RATIO = 0.08;
const MAX_STUDIO_DF = 450;
const MAX_CAST_DF = 180;

export function popcount31(n) {
  let x = (Number(n) || 0) >>> 0;
  let c = 0;
  while (x) {
    x &= x - 1;
    c++;
  }
  return c;
}

/**
 * 1:1 with `CatalogNeighborSpec.featureSim`.
 * Uses integer generalized Sorensen-Dice on multiset weights so dot <= min(sumA, sumB)
 * and result is symmetric, monotone in dot, and strictly in [0, 1000].
 */
export function featureSim(dot, sumA, sumB) {
  const d = Math.max(0, Math.floor(Number(dot) || 0));
  const a = Math.max(0, Math.floor(Number(sumA) || 0));
  const b = Math.max(0, Math.floor(Number(sumB) || 0));
  if (a + b === 0) return 0;
  return Math.min(1000, Math.floor((2000 * d) / (a + b)));
}

/**
 * 1:1 with `CatalogNeighborSpec.neighborScore`.
 * Weighted milli-scale similarity strictly bounded in [0, 1000].
 */
export function neighborScore(featSimVal, genreSimVal, eraProxVal, mediaBonusVal, qualBonusVal) {
  const fs = Math.min(1000, Math.max(0, Math.floor(Number(featSimVal) || 0)));
  const gs = Math.min(1000, Math.max(0, Math.floor(Number(genreSimVal) || 0)));
  const ep = Math.min(1000, Math.max(0, Math.floor(Number(eraProxVal) || 0)));
  const mb = Math.min(1000, Math.max(0, Math.floor(Number(mediaBonusVal) || 0)));
  const qb = Math.min(1000, Math.max(0, Math.floor(Number(qualBonusVal) || 0)));
  return Math.floor((68 * fs + 14 * gs + 6 * ep + 6 * mb + 6 * qb) / 100);
}

/** 1:1 with `CatalogNeighborSpec.relationSim`: an explicit relation lifts similarity to `MIN_NEIGHBOR_SIM`. */
export function relationSim(related, sim) {
  return related ? Math.max(sim, MIN_NEIGHBOR_SIM) : sim;
}

/**
 * 1:1 with `CatalogNeighborSpec.neighborAllowedForKids` and `neighborAllowedForMaxAge`.
 * Shared by builder tests and Cloudflare Worker `/v1/neighbors` & `/v1/franchise`.
 */
export function neighborAllowedForKids(n) {
  return !!(n && !n.isAdult && !n.kidsBlocked && n.kidsSafe);
}

export function neighborAllowedForMaxAge(maxAge, n) {
  if (!n || n.isAdult || n.kidsBlocked) return false;
  if (typeof n.ageRating === "number" && Number.isInteger(n.ageRating) && n.ageRating >= 0) {
    return n.ageRating <= maxAge;
  }
  return !!n.unratedKidsSafe;
}

export function filterNeighborsForAudience(list, { maxAge = null, kidsSafe = false, includeAdult = false } = {}) {
  const arr = Array.isArray(list) ? list : [];
  if (maxAge !== null && maxAge !== undefined) {
    // A given but invalid age (negative, fractional, NaN) fails closed: nothing passes, never unrestricted.
    if (typeof maxAge !== "number" || !Number.isInteger(maxAge) || maxAge < 0) return [];
    return arr.filter((n) => neighborAllowedForMaxAge(maxAge, n));
  }
  if (kidsSafe) {
    return arr.filter((n) => neighborAllowedForKids(n));
  }
  return includeAdult ? arr : arr.filter((n) => !(n && n.isAdult));
}

function genreJaccardMilli(maskA, maskB) {
  const a = (Number(maskA) || 0) >>> 0;
  const b = (Number(maskB) || 0) >>> 0;
  const inter = popcount31(a & b);
  if (!inter) return 0;
  const uni = popcount31(a | b);
  return uni ? Math.floor((inter * 1000) / uni) : 0;
}

function eraProximityMilli(yearA, yearB) {
  const a = Number(yearA) || 0;
  const b = Number(yearB) || 0;
  if (!a || !b) return 500;
  const diff = Math.abs(a - b);
  if (diff <= 5) return 1000;
  if (diff <= 12) return 750;
  if (diff <= 25) return 450;
  return 150;
}

function mediaCohortMilli(a, b) {
  const sameMedia = a.media === b.media;
  const sameAnime = !!a.is_anime === !!b.is_anime;
  if (sameMedia && sameAnime) return 1000;
  if (sameAnime && a.is_anime) return 750;
  if (sameMedia) return 500;
  return 250;
}

/**
 * Maps a builder tag row to its neighbor feature key. The assembler stores AniList themes as plain text with
 * `source: "anilist"` (D1 `title_tags` shape) and TVmaze/IMDb/TMDB-name tags as plain genre-like text; only
 * prefixed keys (`sub:`, `kw:`, `al:`, `tvm:`) and AniList themes become features (genres score via bitmask).
 */
export function featureTagOf(t) {
  const tag = String((t && t.tag) || "");
  if (!tag) return "";
  if (tag.includes(":")) return tag;
  if (t.source === "anilist") return `al:${tag.toLowerCase()}`;
  return "";
}

function prettyTagLabel(rawTag) {
  const s = String(rawTag || "");
  if (s.startsWith("sub:")) {
    return s.slice(4).replace(/-/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
  }
  if (s.startsWith("al:") || s.startsWith("tvm:") || s.startsWith("imdb:")) {
    return s.slice(s.indexOf(":") + 1).replace(/\b\w/g, (c) => c.toUpperCase());
  }
  return "";
}

function prettyRelLabel(rel) {
  if (rel === "collection") return "Same franchise";
  if (rel === "prequel") return "Prequel";
  if (rel === "sequel") return "Sequel";
  if (rel === "spin_off") return "Spin-off";
  if (rel === "side_story") return "Side story";
  return "";
}

/**
 * Computes deterministic top-K cross-DB neighbors for every record.
 * Emits slim R2-friendly entries (`{ id, pk, sim, why, rel? }`, ~70 B each -> ~60-85 KB per 1024-way shard
 * at 54k titles) which the Worker hydrates live from D1 so kids safety, age ratings, release dates,
 * and vote counts are ALWAYS fresh (never stale from R2).
 */
export function buildNeighborGraph(records, { topK = MAX_NEIGHBORS_K, minSim = MIN_NEIGHBOR_SIM } = {}) {
  const list = Array.isArray(records) ? records : [];
  const N = list.length;
  const out = new Map();
  if (N < 2) return out;

  const maxTagDf = Math.max(40, Math.floor(N * MAX_FEATURE_DF_RATIO));
  const pkToIdx = new Map();
  for (let i = 0; i < N; i++) pkToIdx.set(list[i].pk, i);

  // Pass 1: extract raw feature keys & document frequencies
  const rawFeaturesPerTitle = new Array(N);
  const featDf = new Map();
  const featMeta = new Map(); // featKey -> { kind, baseMul, label }

  const registerFeat = (key, kind, baseMul, label) => {
    featDf.set(key, (featDf.get(key) || 0) + 1);
    if (!featMeta.has(key)) featMeta.set(key, { kind, baseMul, label });
  };

  for (let i = 0; i < N; i++) {
    const r = list[i];
    const feats = new Set();

    // 1. Cross-DB subgenres & thematic tags (skip raw genre tags; genres are scored via bitmask Jaccard)
    for (const t of Array.isArray(r.tags) ? r.tags : []) {
      const tag = featureTagOf(t);
      if (!tag) continue;
      if (tag.startsWith("sub:")) {
        if (!feats.has(tag)) {
          feats.add(tag);
          registerFeat(tag, "sub", 260, prettyTagLabel(tag));
        }
      } else if (tag.startsWith("kw:") || tag.startsWith("al:") || tag.startsWith("tvm:")) {
        if (!feats.has(tag)) {
          feats.add(tag);
          registerFeat(tag, "tag", tag.startsWith("al:") ? 180 : 155, prettyTagLabel(tag));
        }
      }
    }

    // 2. People (directors/creators highest, focused studios/networks, top cast)
    for (const p of Array.isArray(r.people) ? r.people : []) {
      const personId = p && (p.person_id || p.personId);
      if (!personId) continue;
      if (p.role === "director" || p.role === "creator") {
        const key = `mk:${personId}`;
        if (!feats.has(key)) {
          feats.add(key);
          registerFeat(key, "maker", 320, p.role === "director" ? `Director: ${p.name}` : `Creator: ${p.name}`);
        }
      } else if (p.role === "company" || p.role === "network") {
        const key = `st:${personId}`;
        if (!feats.has(key)) {
          feats.add(key);
          registerFeat(key, "studio", 125, p.name ? `Studio: ${p.name}` : "");
        }
      } else if (p.role === "cast" && Number(p.ord) < 3) {
        const key = `cs:${personId}`;
        if (!feats.has(key)) {
          feats.add(key);
          registerFeat(key, "cast", 85, p.name ? `Cast: ${p.name}` : "");
        }
      }
    }

    // 3. Collection / franchise membership (moderate signal; explicit rel badge added below)
    if (r.collection_id) {
      const key = `col:${r.collection_id}`;
      if (!feats.has(key)) {
        feats.add(key);
        registerFeat(key, "col", 240, "Same franchise");
      }
    }

    rawFeaturesPerTitle[i] = [...feats];
  }

  // Pass 2: assign compact numeric IDs to informative features (df >= 2 and within DF cap) + compute integer IDF weights
  const featKeyToId = new Map();
  const featIdWeight = [];
  const featIdLabel = [];
  const postings = [];

  for (const [key, df] of featDf.entries()) {
    if (df < 2) continue;
    const meta = featMeta.get(key);
    if (meta.kind === "tag" && df > maxTagDf) continue;
    if (meta.kind === "studio" && df > MAX_STUDIO_DF) continue;
    if (meta.kind === "cast" && df > MAX_CAST_DF) continue;
    const id = featIdWeight.length;
    featKeyToId.set(key, id);
    const idf = Math.max(10, Math.round(Math.log(1 + N / (1 + df)) * 100));
    const w = Math.max(1, Math.round((meta.baseMul * idf) / 100));
    featIdWeight.push(w);
    featIdLabel.push(meta.label || "");
    postings.push([]);
  }

  const titleFeatIds = new Array(N);
  const titleSumW = new Uint32Array(N);
  const relLookup = new Array(N); // Map<targetIdx, rel>

  for (let i = 0; i < N; i++) {
    const r = list[i];
    const fIds = [];
    let sum = 0;
    for (const key of rawFeaturesPerTitle[i]) {
      const fid = featKeyToId.get(key);
      if (fid === undefined) continue;
      fIds.push(fid);
      sum += featIdWeight[fid];
      postings[fid].push(i);
    }
    titleFeatIds[i] = fIds;
    titleSumW[i] = sum;

    if (Array.isArray(r.relations) && r.relations.length) {
      const rm = new Map();
      for (const rel of r.relations) {
        const tidx = pkToIdx.get(rel.toPk);
        if (tidx !== undefined && tidx !== i && !rm.has(tidx)) rm.set(tidx, rel.rel);
      }
      relLookup[i] = rm;
    } else {
      relLookup[i] = null;
    }
  }
  rawFeaturesPerTitle.length = 0;

  // Cap large posting lists to top-scored titles for bounded O(N) runtime while keeping deterministic order
  for (let fid = 0; fid < postings.length; fid++) {
    const arr = postings[fid];
    if (arr.length > MAX_POSTING_LIST) {
      arr.sort((a, b) => (list[b].score - list[a].score) || (list[a].pk - list[b].pk));
      arr.length = MAX_POSTING_LIST;
    }
  }

  // Pass 3: score candidate neighbors per title via sparse dot accumulator
  const dotArr = new Uint32Array(N);
  const touchedFlag = new Uint8Array(N);
  const reason1Arr = new Int32Array(N).fill(-1);
  const reason2Arr = new Int32Array(N).fill(-1);
  const touched = [];

  for (let i = 0; i < N; i++) {
    const seed = list[i];
    const fIds = titleFeatIds[i];
    const sumA = titleSumW[i];
    const seedRels = relLookup[i];
    if ((!fIds.length || !sumA) && (!seedRels || !seedRels.size)) {
      out.set(seed.id, []);
      continue;
    }

    touched.length = 0;
    for (let k = 0; k < fIds.length; k++) {
      const fid = fIds[k];
      const w = featIdWeight[fid];
      const plist = postings[fid];
      for (let p = 0; p < plist.length; p++) {
        const j = plist[p];
        if (j === i) continue;
        if (!touchedFlag[j]) {
          touchedFlag[j] = 1;
          touched.push(j);
          reason1Arr[j] = fid;
          reason2Arr[j] = -1;
        } else {
          // Track top 2 highest-weight shared features with human-readable labels
          const r1 = reason1Arr[j];
          const r2 = reason2Arr[j];
          if (featIdLabel[fid]) {
            if (r1 < 0 || !featIdLabel[r1] || w > featIdWeight[r1]) {
              reason2Arr[j] = r1;
              reason1Arr[j] = fid;
            } else if (r2 < 0 || !featIdLabel[r2] || w > featIdWeight[r2]) {
              reason2Arr[j] = fid;
            }
          }
        }
        dotArr[j] += w;
      }
    }

    // Include explicit relations (prequel/sequel/collection) even when a title has 0 informative features
    if (seedRels) {
      for (const j of seedRels.keys()) {
        if (j !== i && !touchedFlag[j]) {
          touchedFlag[j] = 1;
          touched.push(j);
          reason1Arr[j] = -1;
          reason2Arr[j] = -1;
        }
      }
    }

    const scored = [];
    for (let t = 0; t < touched.length; t++) {
      const j = touched[t];
      const dot = dotArr[j];
      const r1 = reason1Arr[j];
      const r2 = reason2Arr[j];
      dotArr[j] = 0;
      touchedFlag[j] = 0;
      reason1Arr[j] = -1;
      reason2Arr[j] = -1;

      const cand = list[j];
      const rel = seedRels ? (seedRels.get(j) || null) : null;
      const fSim = dot > 0 ? featureSim(dot, sumA, titleSumW[j]) : 0;
      const gSim = genreJaccardMilli(seed.genre_mask, cand.genre_mask);
      const eProx = eraProximityMilli(seed.year, cand.year);
      const mBonus = mediaCohortMilli(seed, cand);
      const qBonus = cand.score;
      const sim = relationSim(!!rel, neighborScore(fSim, gSim, eProx, mBonus, qBonus));

      if (sim < minSim) continue;
      // Require either explicit relation, genre overlap, or strong shared thematic/creator signal
      if (!rel && gSim === 0 && fSim < 320) continue;

      const why = [];
      const relLabel = prettyRelLabel(rel);
      if (relLabel) why.push(relLabel);
      if (r1 >= 0 && featIdLabel[r1] && !why.includes(featIdLabel[r1])) why.push(featIdLabel[r1]);
      if (r2 >= 0 && featIdLabel[r2] && !why.includes(featIdLabel[r2])) why.push(featIdLabel[r2]);

      scored.push({
        pk: cand.pk,
        id: cand.id,
        score: cand.score,
        sim,
        ...(rel ? { rel } : {}),
        why: why.slice(0, 2),
      });
    }

    // 1:1 with `CatalogNeighborSpec.neighborBetter`: sim DESC, score DESC, pk ASC
    scored.sort((a, b) => (b.sim - a.sim) || (b.score - a.score) || (a.pk - b.pk));
    const finalList = scored.slice(0, topK).map(({ score: _s, ...entry }) => entry);
    out.set(seed.id, finalList);
  }

  return out;
}
