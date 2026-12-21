// Shared frozen taxonomy, 31-bit bitmasks, deterministic PK & 1024-way R2 shard helpers
// used by both `tools/catalog-builder` and `tools/catalog-worker`.
// Pure JS (zero Node-only imports) so Cloudflare Workers and Node 22 execute identical math.

import { veraGenres } from "../../vera/reco/genres.js";

export const SCHEMA_VERSION = 1;

// Frozen append-only TMDB genre ID -> bit index (0..26, strictly < 31).
// Never reorder existing entries; only append new ones at the end.
export const GENRE_BITS = Object.freeze({
  28: 0,     // Action
  12: 1,     // Adventure
  16: 2,     // Animation
  35: 3,     // Comedy
  80: 4,     // Crime
  99: 5,     // Documentary
  18: 6,     // Drama
  10751: 7,  // Family
  14: 8,     // Fantasy
  36: 9,     // History
  27: 10,    // Horror
  10402: 11, // Music
  9648: 12,  // Mystery
  10749: 13, // Romance
  878: 14,   // Sci-Fi
  10770: 15, // TV Movie
  53: 16,    // Thriller
  10752: 17, // War
  37: 18,    // Western
  10759: 19, // Action & Adventure
  10762: 20, // Kids
  10763: 21, // News
  10764: 22, // Reality
  10765: 23, // Sci-Fi & Fantasy
  10766: 24, // Soap
  10767: 25, // Talk
  10768: 26, // War & Politics
});

// Frozen append-only subgenre key -> flat bit index (0..61).
// Bits 0..30 live in `subgenre_lo`; bits 31..61 live in `subgenre_hi` (shifted by -31).
export const SUBGENRE_BITS = Object.freeze({
  "noir": 0,
  "cozy": 1,
  "slice-of-life": 2,
  "isekai": 3,
  "iyashikei": 4,
  "mecha": 5,
  "cyberpunk": 6,
  "time-loop": 7,
  "whodunit": 8,
  "heist": 9,
  "folk-horror": 10,
  "supernatural": 11,
  "dark-comedy": 12,
  "slow-burn": 13,
  "true-crime": 14,
  "procedural": 15,
  "miniseries": 16,
  "courtroom": 17,
  "medical": 18,
  "espionage": 19,
  "survival": 20,
  "post-apocalyptic": 21,
  "space-opera": 22,
  "martial-arts": 23,
  "sports": 24,
  "coming-of-age": 25,
  "road-trip": 26,
  "period-piece": 27,
  "monster": 28,
  "found-family": 29,
  "psychological": 30,
  "satire": 31,
  "biopic": 32,
  "nature": 33,
  "musical": 34,
  "revenge": 35,
});

// Frozen append-only awards bitmask (bits 0..30, Layer 2 Wikidata ready).
export const AWARDS_BITS = Object.freeze({
  "oscar_winner": 0,
  "oscar_nominee": 1,
  "emmy_winner": 2,
  "emmy_nominee": 3,
  "cannes": 4,
  "sundance": 5,
  "venice": 6,
  "berlin": 7,
  "bafta": 8,
  "golden_globe": 9,
  "anime_award": 10,
});

// Movie -> TV genre mapping matching vera/search.js & vera/reco/mood-sources.js
export const MOVIE_TO_TV_GENRE = Object.freeze({
  28: 10759,
  12: 10759,
  878: 10765,
  14: 10765,
  10752: 10768,
  16: 16,
  35: 35,
  80: 80,
  99: 99,
  18: 18,
  10751: 10751,
  9648: 9648,
  37: 37,
});

// Reverse map: TV composite genres expand back to matching movie genres when querying movies
export const TV_TO_MOVIE_GENRES = Object.freeze({
  10759: [28, 12],
  10765: [878, 14],
  10768: [10752],
  10762: [10751],
});

const SUBGENRE_BY_BIT = Object.freeze(
  Object.fromEntries(Object.entries(SUBGENRE_BITS).map(([k, b]) => [b, k]))
);

export function bit31(idx) {
  return Number.isInteger(idx) && idx >= 0 && idx < 31 ? (1 << idx) : 0;
}

const GENRE_BY_BIT = Object.freeze(
  Object.fromEntries(Object.entries(GENRE_BITS).map(([id, b]) => [b, Number(id)]))
);

export function encodeGenreMask(genreIds) {
  let mask = 0;
  for (const raw of Array.isArray(genreIds) ? genreIds : []) {
    const bit = GENRE_BITS[Number(raw)];
    if (bit !== undefined) mask |= bit31(bit);
  }
  return mask;
}

export function decodeGenreMask(mask) {
  const out = [];
  const n = Number(mask) || 0;
  for (let i = 0; i < 31; i++) {
    if ((n & (1 << i)) !== 0 && GENRE_BY_BIT[i] !== undefined) out.push(GENRE_BY_BIT[i]);
  }
  return out;
}

/**
 * Translates an array of user/Mood genre IDs into separate movie & TV genre masks
 * so `media=all` queries never drop TV shows when Movie Action (28) or Sci-Fi (878) is requested.
 */
export function encodeMediaGenreMasks(genreIds) {
  let movieMask = 0;
  let tvMask = 0;
  for (const raw of Array.isArray(genreIds) ? genreIds : []) {
    const gid = Number(raw);
    if (!Number.isInteger(gid) || gid <= 0) continue;
    // Movie side
    if (TV_TO_MOVIE_GENRES[gid]) {
      for (const mg of TV_TO_MOVIE_GENRES[gid]) {
        const b = GENRE_BITS[mg];
        if (b !== undefined) movieMask |= bit31(b);
      }
    } else if (GENRE_BITS[gid] !== undefined) {
      movieMask |= bit31(GENRE_BITS[gid]);
    }
    // TV side
    if (gid >= 10759 && gid <= 10768) {
      const b = GENRE_BITS[gid];
      if (b !== undefined) tvMask |= bit31(b);
    } else if (MOVIE_TO_TV_GENRE[gid] !== undefined) {
      const b = GENRE_BITS[MOVIE_TO_TV_GENRE[gid]];
      if (b !== undefined) tvMask |= bit31(b);
    } else if (GENRE_BITS[gid] !== undefined) {
      tvMask |= bit31(GENRE_BITS[gid]);
    }
  }
  return { movieMask, tvMask };
}

export function encodeSubgenreMasks(keys) {
  let lo = 0;
  let hi = 0;
  for (const raw of Array.isArray(keys) ? keys : []) {
    const k = String(raw || "").toLowerCase().trim();
    const bit = SUBGENRE_BITS[k];
    if (bit === undefined) continue;
    if (bit < 31) lo |= bit31(bit);
    else if (bit < 62) hi |= bit31(bit - 31);
  }
  return { lo, hi };
}

export function decodeSubgenreMasks(lo, hi) {
  const out = [];
  const loN = Number(lo) || 0;
  const hiN = Number(hi) || 0;
  for (let i = 0; i < 31; i++) {
    if ((loN & (1 << i)) !== 0 && SUBGENRE_BY_BIT[i]) out.push(SUBGENRE_BY_BIT[i]);
  }
  for (let i = 0; i < 31; i++) {
    if ((hiN & (1 << i)) !== 0 && SUBGENRE_BY_BIT[31 + i]) out.push(SUBGENRE_BY_BIT[31 + i]);
  }
  return out;
}

export const CANONICAL_SOURCE_MATERIALS = Object.freeze([
  "book",
  "manga",
  "comic",
  "video_game",
  "true_story",
  "play",
  "short_story",
  "original",
]);

const AWARD_BY_BIT = Object.freeze(
  Object.fromEntries(Object.entries(AWARDS_BITS).map(([k, bit]) => [bit, k]))
);

export function encodeAwardsMask(keys) {
  let mask = 0;
  for (const raw of Array.isArray(keys) ? keys : []) {
    const bit = AWARDS_BITS[String(raw || "").toLowerCase().trim()];
    if (bit !== undefined) mask |= bit31(bit);
  }
  return mask;
}

export function decodeAwardsMask(mask) {
  const out = [];
  const n = Number(mask) || 0;
  for (let i = 0; i < 31; i++) {
    if ((n & (1 << i)) !== 0 && AWARD_BY_BIT[i]) out.push(AWARD_BY_BIT[i]);
  }
  return out;
}

/**
 * Deterministic collision-free integer PK matching SQLite `content_rowid='pk'` across local SQLite and D1.
 * Uses arithmetic `* 2` (safe up to 2^52) rather than 32-bit bitwise `<< 1`.
 */
export function titlePk(media, tmdbId) {
  const id = Number(tmdbId);
  if (!Number.isInteger(id) || id <= 0) throw new Error(`Invalid tmdbId: ${tmdbId}`);
  if (media !== "movie" && media !== "tv") throw new Error(`Invalid media: ${media}`);
  return id * 2 + (media === "tv" ? 1 : 0);
}

export function titleId(media, tmdbId) {
  return `${media}:${Number(tmdbId)}`;
}

export function parseTitleId(raw) {
  const s = String(raw || "").trim();
  const m = /^(movie|tv):(\d+)$/.exec(s);
  if (!m) return null;
  const media = m[1];
  const tmdbId = Number(m[2]);
  if (!Number.isSafeInteger(tmdbId) || tmdbId <= 0) return null;
  return { media, tmdbId, id: `${media}:${tmdbId}`, pk: titlePk(media, tmdbId) };
}

/** Default R2 shard width: 1024 shards (`episodes/`, `franchises/`). */
export const SHARD_BITS = 10;
/**
 * Neighbor shards use 4096 buckets: 18 entries per title with `why` labels make a 1024-way shard about
 * 127 KB at 54k titles, right at `MAX_SHARD_BYTES`; 4096 keeps it near 32 KB with room to grow.
 */
export const NEIGHBOR_SHARD_BITS = 12;

/**
 * Synchronous deterministic shard key (3 hex chars, `000`..`3ff` at 10 bits, `000`..`fff` at 12 bits)
 * using 32-bit FNV-1a + Murmur3 finalizer. Identical in Cloudflare Workers and Node 22.
 */
export function shardOf(key, bits = SHARD_BITS) {
  const s = String(key || "");
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  const b = bits === NEIGHBOR_SHARD_BITS ? NEIGHBOR_SHARD_BITS : SHARD_BITS;
  return ((h >>> 0) & ((1 << b) - 1)).toString(16).padStart(3, "0");
}

/**
 * Compiles cross-DB subgenres for a title (vera/proofs/SubgenreMatchSpec.lean `subMatches`). Strong evidence
 * tags it alone: one of the subgenre's `tmdbKeywords` IDs, its key, label or an alias in the tag strings, one of
 * its `anilistTags`, or one of its `anilistDefiningGenres`. Weak concepts need two different ones
 * (`veraGenres.matchSubgenres`). `discoverKeywords` and retrieval-only `anilistGenres` never tag a title.
 * Miniseries also comes from TV metadata.
 */
export function matchTitleSubgenres({
  tmdbKeywordIds = [],
  tagStrings = [],
  anilistGenres = [],
  anilistTags = [],
  isMiniseries = false,
  tmdbKeywords = [],
} = {}) {
  const kwSet = new Set((Array.isArray(tmdbKeywordIds) ? tmdbKeywordIds : []).map(Number).filter((n) => n > 0));
  const alGenreSet = new Set((Array.isArray(anilistGenres) ? anilistGenres : []).map((s) => String(s || "").toLowerCase().trim()));
  const alTagSet = new Set((Array.isArray(anilistTags) ? anilistTags : []).map((s) => String(s || "").toLowerCase().trim()));
  const lowTags = [...new Set((Array.isArray(tagStrings) ? tagStrings : []).map((t) => String(t || "").toLowerCase().trim()).filter(Boolean))];
  const kwNames = new Map((Array.isArray(tmdbKeywords) ? tmdbKeywords : []).filter((k) => k && Number(k.id) > 0 && k.name).map((k) => [Number(k.id), String(k.name)]));
  const matched = new Set();
  if (isMiniseries) matched.add("miniseries");
  const has = (list, set, norm) => Array.isArray(list) && list.some((x) => set.has(norm(x)));
  const low = (x) => String(x).toLowerCase();
  for (const [key, spec] of Object.entries(veraGenres.SUBGENRES)) {
    if (matched.has(key)) continue;
    if (has(spec.tmdbKeywords, kwSet, Number) || has(spec.anilistTags, alTagSet, low) || has(spec.anilistDefiningGenres, alGenreSet, low)) {
      matched.add(key);
      continue;
    }
    // Keyword IDs, the key/label/aliases, and weak pairs; retrieval-only keyword names are weak evidence only.
    if (veraGenres.matchKeyed(key, lowTags, kwSet, kwNames)) matched.add(key);
  }
  return [...matched].sort();
}

/** The catalog's tag token: lowercase ASCII words, apostrophes dropped, other punctuation as spaces. */
export function normalizeTagToken(raw) {
  return String(raw || "")
    .toLowerCase()
    .replace(/['’`´]/g, "")
    .replace(/[^a-z0-9\s-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function taxonomyPayload() {
  return {
    schemaVersion: SCHEMA_VERSION,
    genres: GENRE_BITS,
    genreNames: veraGenres.TMDB_GENRE_NAMES,
    subgenres: SUBGENRE_BITS,
    subgenreLabels: Object.fromEntries(
      Object.entries(veraGenres.SUBGENRES).map(([k, v]) => [k, { label: v.label, adultOnly: !!v.adultOnly, anime: !!v.anime }])
    ),
    awards: AWARDS_BITS,
  };
}
