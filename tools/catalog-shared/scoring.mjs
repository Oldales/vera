// 1:1 JavaScript implementation of `vera/proofs/CatalogScoringSpec.lean`.
// Pure JS (zero Node-only imports): integer milli-scale (0..1000) calibration, Bayesian shrinkage,
// confidence-weighted multi-DB composite rating, band-shaped Hidden Gem score, fail-closed
// Kids Safety + numeric maxAge parity with `VeraRestrict.kt` / `dxbi.plugin.js`, and AniList rollup.

export const VOTELESS_MAX_WEIGHT = 600;
export const VOTELESS_CONF_CAP = 150;
export const CONF_SCALE = 4000;

// Hidden Gem v2 (CatalogScoringSpec.lean section 4)
export const GEM_MIN_SCORE = 740;
export const GEM_MIN_CONF = 350;
export const GEM_MAX_SPREAD = 120;
export const GEM_DOC_FACTOR = 850;
export const GEM_AWARD_STEP = 15;
export const GEM_AWARD_MAX = 3;
export const GEM_ERA_YEAR = 2000;
export const GEM_ERA_CAP = 90;
// Trapezoid popularity bands. Each top edge `d` is at most 860 (GEM_MAINSTREAM, CatalogScoringSpec
// mainstream_never_gem), well under computePopularity's vote cap (950). REV 175 lowered the tops from movie
// 880/950 and series 820/940: the old falling edge let mainstream titles in with a small gem score.
export const GEM_BANDS = Object.freeze({
  movie: Object.freeze({ a: 450, b: 650, c: 820, d: 860 }),
  tv: Object.freeze({ a: 450, b: 650, c: 780, d: 840 }),
});
// Talk, News, Reality, Soap are never gems; neither is a concert film (Music 10402 + Documentary 99).
export const GEM_BLOCKED_GENRES = new Set([10767, 10763, 10764, 10766]);
// Award ceremonies as AWARDS_BITS groups (taxonomy.mjs): Oscar (winner|nominee), Emmy (winner|nominee),
// Cannes, Sundance, Venice, Berlin, BAFTA, Golden Globe, anime award.
export const AWARD_GROUPS = Object.freeze([3, 12, 16, 32, 64, 128, 256, 512, 1024]);
// Highest Rated: composite score + at most 9 for awards (CatalogScoringSpec.lean section 4b).
export const RATED_AWARD_STEP = 3;
export const RATED_AWARD_MAX = 3;

// Exact match to CatalogScoringSpec.lean, MoodSpec.lean, vera/reco/genres.js, dxbi.plugin.js
export const KIDS_BANNED_FILM_GENRES = new Set([27, 53, 80, 10752, 10749]);
export const KIDS_BANNED_TV_GENRES = new Set([10768, 80]);
export const GROWN_GENRES = new Set([27, 53, 80, 10752, 10768, 9648, 10764, 10767, 10763]);
export const KID_EVIDENCE_GENRES = new Set([10751, 10762]); // Animation (16) intentionally excluded!

export const ANILIST_BLOCKED_GENRES = new Set(["ecchi", "hentai", "horror", "thriller", "psychological"]);
export const ANILIST_BLOCKED_TAGS = new Set(["gore", "nudity", "suicide", "drugs", "torture"]);
// Explicit tags that mark an anime title as adult (hidden by default, not just kids-blocked).
export const EXPLICIT_ANIME_ADULT_TAGS = new Set(["hentai", "anal sex", "public sex", "ahegao", "erotica"]);

// Per-source calibration parameters mapping raw milli-scores (0..1000) onto a common 0..1000 scale.
// Accounts for IMDb TV skew (~7.5 avg vs ~6.5 film), TMDB top-end compression, and AniList scale.
const CALIBRATION = Object.freeze({
  imdb: {
    movie: { lo: 300, hi: 920, outLo: 180, outHi: 985, priorScore: 635, priorM: 2500, baseWeight: 3200 },
    tv:    { lo: 350, hi: 940, outLo: 180, outHi: 985, priorScore: 680, priorM: 1000, baseWeight: 3200 },
    anime: { lo: 350, hi: 920, outLo: 180, outHi: 980, priorScore: 680, priorM: 800,  baseWeight: 2600 },
  },
  tmdb: {
    movie: { lo: 350, hi: 860, outLo: 200, outHi: 970, priorScore: 625, priorM: 350,  baseWeight: 1800 },
    tv:    { lo: 400, hi: 880, outLo: 200, outHi: 970, priorScore: 675, priorM: 120,  baseWeight: 1500 },
    anime: { lo: 420, hi: 880, outLo: 200, outHi: 965, priorScore: 685, priorM: 100,  baseWeight: 1300 },
  },
  anilist: {
    movie: { lo: 400, hi: 890, outLo: 200, outHi: 980, priorScore: 675, priorM: 500,  baseWeight: 2600 },
    tv:    { lo: 400, hi: 900, outLo: 200, outHi: 985, priorScore: 680, priorM: 500,  baseWeight: 2800 },
    anime: { lo: 400, hi: 900, outLo: 200, outHi: 985, priorScore: 680, priorM: 500,  baseWeight: 2800 },
  },
  tvmaze: {
    movie: { lo: 400, hi: 900, outLo: 200, outHi: 940, priorScore: 660, priorM: 0,    baseWeight: 450, voteless: true },
    tv:    { lo: 400, hi: 900, outLo: 200, outHi: 940, priorScore: 660, priorM: 0,    baseWeight: 450, voteless: true },
    anime: { lo: 400, hi: 900, outLo: 200, outHi: 940, priorScore: 660, priorM: 0,    baseWeight: 350, voteless: true },
  },
  rt: {
    movie: { lo: 150, hi: 1000, outLo: 180, outHi: 960, priorScore: 650, priorM: 0,   baseWeight: 550, voteless: true },
    tv:    { lo: 150, hi: 1000, outLo: 180, outHi: 960, priorScore: 670, priorM: 0,   baseWeight: 500, voteless: true },
    anime: { lo: 150, hi: 1000, outLo: 180, outHi: 960, priorScore: 670, priorM: 0,   baseWeight: 400, voteless: true },
  },
  metacritic: {
    movie: { lo: 200, hi: 950, outLo: 180, outHi: 970, priorScore: 640, priorM: 0,    baseWeight: 600, voteless: true },
    tv:    { lo: 200, hi: 950, outLo: 180, outHi: 970, priorScore: 660, priorM: 0,    baseWeight: 550, voteless: true },
    anime: { lo: 200, hi: 950, outLo: 180, outHi: 970, priorScore: 660, priorM: 0,    baseWeight: 450, voteless: true },
  },
});

export function clampMilli(x) {
  const n = Math.floor(Number(x) || 0);
  if (n <= 0) return 0;
  return n >= 1000 ? 1000 : n;
}

export function calibrateLinear(raw, lo, hi, outLo, outHi) {
  const r = Math.floor(Number(raw) || 0);
  if (r <= lo) return clampMilli(outLo);
  if (r >= hi) return clampMilli(outHi);
  const span = hi - lo;
  const outSpan = outHi - outLo;
  return clampMilli(outLo + Math.floor(((r - lo) * outSpan) / span));
}

export function shrinkScore(cal, votes, priorScore, priorM) {
  const c = Math.max(0, Math.floor(Number(cal) || 0));
  const v = Math.max(0, Math.floor(Number(votes) || 0));
  const p = Math.max(0, Math.floor(Number(priorScore) || 0));
  const m = Math.max(0, Math.floor(Number(priorM) || 0));
  if (v + m === 0) return p;
  return Math.floor((v * c + m * p) / (v + m));
}

export function sourceShrunk(s) {
  if (s.voteless) return clampMilli(s.cal);
  return shrinkScore(clampMilli(s.cal), s.votes, clampMilli(s.priorScore), s.priorM);
}

export function effectiveWeight(s) {
  const bw = Math.max(0, Math.floor(Number(s.baseWeight) || 0));
  if (bw === 0) return 0;
  if (s.voteless) return Math.min(bw, VOTELESS_MAX_WEIGHT);
  const v = Math.max(0, Math.floor(Number(s.votes) || 0));
  if (v === 0) return 0;
  const m = Math.max(0, Math.floor(Number(s.priorM) || 0));
  return Math.max(1, Math.floor((bw * v) / (v + m)));
}

export function computeComposite(sources) {
  let tw = 0;
  let ws = 0;
  let vw = 0;
  let active = 0;
  for (const s of Array.isArray(sources) ? sources : []) {
    const w = effectiveWeight(s);
    if (w <= 0) continue;
    active++;
    tw += w;
    ws += w * sourceShrunk(s);
    if (!s.voteless) vw += w;
  }
  const score = tw === 0 ? 0 : Math.floor(ws / tw);
  const scoreConf = vw > 0
    ? Math.min(1000, Math.floor((vw * 1000) / CONF_SCALE))
    : (tw > 0 ? VOTELESS_CONF_CAP : 0);
  return { score, scoreConf, sourceCount: active };
}

/**
 * Computes normalized popularity (0..1000) anchored primarily on cumulative multi-DB log vote volume
 * (so famous classics like The Godfather never masquerade as Hidden Gems), with a small bounded
 * trending component (0..120) from TMDB popularity.
 */
export function computePopularity({ imdbV = 0, tmdbV = 0, alV = 0, tmdbPop = 0, media = "movie" } = {}) {
  const iv = Math.max(0, Number(imdbV) || 0);
  const tv = Math.max(0, Number(tmdbV) || 0);
  const av = Math.max(0, Number(alV) || 0);
  // Weighted effective lifetime vote volume (TV/anime have lower vote ceilings than blockbuster films)
  const scale = media === "tv" ? 2.2 : 1.0;
  const combinedVotes = Math.max(iv, tv * 6, av * 2.5) * scale + Math.min(iv, tv * 4) * 0.25;
  // log10(1 + combinedVotes): ~2.0 at 100 votes, ~5.7 at 500k votes -> maps cleanly to 0..950
  // so 500k+ vote classics sit at the top of the scale even with zero trending popularity.
  const logVol = combinedVotes > 0 ? Math.log10(1 + combinedVotes) : 0;
  const votePop = Math.max(0, Math.min(950, Math.floor(((logVol - 2.0) / 3.7) * 950)));
  // Bounded trending component from TMDB popularity (log-scaled, max 50)
  const tp = Math.max(0, Number(tmdbPop) || 0);
  const trendPop = tp > 0 ? Math.max(0, Math.min(50, Math.floor((Math.log10(1 + tp) / 3.0) * 50))) : 0;
  return clampMilli(votePop + trendPop);
}

const nat = (x) => Math.max(0, Math.floor(Number(x) || 0));

export function bandFactor(k, pop) {
  const p = nat(pop);
  if (p <= k.a || p >= k.d) return 0;
  if (p < k.b) return Math.floor(((p - k.a) * 1000) / (k.b - k.a));
  if (p <= k.c) return 1000;
  return Math.floor(((k.d - p) * 1000) / (k.d - k.c));
}

export function gemBandOf(isTv) {
  return isTv ? GEM_BANDS.tv : GEM_BANDS.movie;
}

/** Pre-2000 vote counts are depressed by the pre-internet era: +2 popularity per year before 2000, max 90. */
export function eraBoost(year) {
  const y = nat(year);
  if (y === 0) return 0;
  return Math.min(GEM_ERA_CAP, Math.max(0, GEM_ERA_YEAR - y) * 2);
}

export function eraPop(pop, year) {
  return Math.min(1000, nat(pop) + eraBoost(year));
}

export function gemGenreBlocked(genreIds) {
  const gs = (Array.isArray(genreIds) ? genreIds : []).map(Number);
  return gs.some((g) => GEM_BLOCKED_GENRES.has(g)) || (gs.includes(10402) && gs.includes(99));
}

/** Raw ratings (milli) of the databases with enough votes behind them to count as evidence. */
export function solidRatings(isTv, { imdbR = 0, imdbV = 0, tmdbR = 0, tmdbV = 0, alR = 0, alV = 0 } = {}) {
  const out = [];
  if (nat(imdbR) > 0 && nat(imdbV) >= (isTv ? 1500 : 3000)) out.push(nat(imdbR));
  if (nat(tmdbR) > 0 && nat(tmdbV) >= (isTv ? 40 : 150)) out.push(nat(tmdbR));
  if (nat(alR) > 0 && nat(alV) >= 5000) out.push(nat(alR));
  return out;
}

/** At least two well-voted databases, agreeing within 1.2 points. */
export function corroborated(xs) {
  if (!Array.isArray(xs) || xs.length < 2) return false;
  return Math.max(...xs) - Math.min(...xs) <= GEM_MAX_SPREAD;
}

export function awardCeremonies(mask) {
  const m = nat(mask);
  return AWARD_GROUPS.filter((g) => (m & g) !== 0).length;
}

function gemRejected({ score, conf, genres, solid }) {
  return gemGenreBlocked(genres) || !corroborated(solid) || nat(score) < GEM_MIN_SCORE || nat(conf) < GEM_MIN_CONF;
}

export function gemBase(g) {
  if (gemRejected(g)) return 0;
  const raw = Math.floor((clampMilli(g.score) * bandFactor(gemBandOf(!!g.isTv), eraPop(g.pop, g.year))) / 1000);
  const genres = (Array.isArray(g.genres) ? g.genres : []).map(Number);
  return genres.includes(99) ? Math.floor((raw * GEM_DOC_FACTOR) / 1000) : raw;
}

/**
 * Hidden Gem score (0..1000): corroborated quality inside a "known but not mainstream" popularity band,
 * plus at most 45 for award ceremonies. Awards never make an ineligible title a gem.
 * `{ score, conf, pop, year, isTv, genres, solid, ceremonies }`.
 */
export function computeGemScore(g) {
  const base = gemBase(g);
  if (base === 0) return 0;
  return Math.min(1000, base + GEM_AWARD_STEP * Math.min(nat(g.ceremonies), GEM_AWARD_MAX));
}

/** Highest Rated's ordering key: never lifts a title above one rated more than 9 higher. */
export function ratedKey(score, ceremonies) {
  return nat(score) + RATED_AWARD_STEP * Math.min(nat(ceremonies), RATED_AWARD_MAX);
}

/**
 * Computes calibrated multi-DB scores for a title record.
 * Raw scale conventions:
 *  - imdbR: 0..1000 (IMDb rating * 100, e.g. 8.4 -> 840)
 *  - tmdbR: 0..1000 (TMDB vote_average * 100, e.g. 7.8 -> 780)
 *  - alR:   0..1000 (AniList meanScore * 10, e.g. 84 -> 840)
 *  - tvmazeR: 0..1000 (TVmaze average * 100)
 *  - rtCritic: 0..1000 (RT % * 10)
 *  - metacritic: 0..1000 (Metacritic * 10)
 */
export function scoreTitle({
  media = "movie",
  isAnime = false,
  imdbR = null, imdbV = 0,
  tmdbR = null, tmdbV = 0, tmdbPop = 0,
  alR = null, alV = 0,
  tvmazeR = null,
  rtCritic = null,
  metacritic = null,
} = {}) {
  const bucket = isAnime ? "anime" : (media === "tv" ? "tv" : "movie");
  const sources = [];

  const addSource = (name, raw, votes = 0) => {
    const r = Number(raw);
    if (!Number.isFinite(r) || r <= 0) return;
    const cfg = CALIBRATION[name][bucket];
    if (!cfg.voteless && (!Number.isFinite(Number(votes)) || Number(votes) <= 0)) return;
    sources.push({
      cal: calibrateLinear(Math.round(r), cfg.lo, cfg.hi, cfg.outLo, cfg.outHi),
      votes: cfg.voteless ? 0 : Math.floor(Number(votes)),
      baseWeight: cfg.baseWeight,
      priorScore: cfg.priorScore,
      priorM: cfg.priorM,
      voteless: !!cfg.voteless,
    });
  };

  addSource("imdb", imdbR, imdbV);
  addSource("tmdb", tmdbR, tmdbV);
  addSource("anilist", alR, alV);
  addSource("tvmaze", tvmazeR, 0);
  addSource("rt", rtCritic, 0);
  addSource("metacritic", metacritic, 0);

  const { score, scoreConf, sourceCount } = computeComposite(sources);
  const pop = computePopularity({ imdbV, tmdbV, alV, tmdbPop, media });
  return { score, scoreConf, sourceCount, pop };
}

// ============================================================================
// Certification -> Numeric Age Rating (1:1 with dxbi.plugin.js & VeraRestrict.kt)
// ============================================================================

export function ratingAge(system, label) {
  const l = String(label || "").trim().toUpperCase();
  if (!l) return null;
  if (system === "us") {
    const us = {
      G: 0, PG: 8, "PG-13": 13, R: 17, "NC-17": 18,
      "TV-Y": 0, "TV-Y7": 7, "TV-Y7-FV": 7, "TV-G": 0, "TV-PG": 8, "TV-14": 14, "TV-MA": 17,
      NR: null, UNRATED: null, "NOT RATED": null,
    };
    return Object.prototype.hasOwnProperty.call(us, l) ? us[l] : null;
  }
  if (system === "uk") {
    const uk = { U: 0, UC: 0, PG: 8, "12": 12, "12A": 12, "15": 15, "18": 18, R18: 18, "R18+": 18 };
    return Object.prototype.hasOwnProperty.call(uk, l) ? uk[l] : null;
  }
  if (l === "L" || /\b0\b/.test(l)) return 0;
  const m = /(\d{1,2})/.exec(l);
  if (!m) return null;
  const n = Number(m[1]);
  return n >= 0 && n <= 21 ? n : null;
}

/**
 * Extracts `{ cert, ageRating }` from TMDB `release_dates` (movie) or `content_ratings` (tv)
 * following Vera's priority: US -> GB -> strictest other known rating.
 * Returns `{ cert: null, ageRating: null }` for NR/Unrated/unknown (NEVER defaults to 0!).
 */
export function extractCertAndAge(media, tmdbInfo) {
  if (!tmdbInfo || typeof tmdbInfo !== "object") return { cert: null, ageRating: null };
  const entries = [];

  if (media === "tv") {
    const list = tmdbInfo.content_ratings && Array.isArray(tmdbInfo.content_ratings.results)
      ? tmdbInfo.content_ratings.results : [];
    for (const row of list) {
      if (!row || !row.rating) continue;
      entries.push({ cc: String(row.iso_3166_1 || "").toUpperCase(), label: String(row.rating).trim() });
    }
  } else {
    const list = tmdbInfo.release_dates && Array.isArray(tmdbInfo.release_dates.results)
      ? tmdbInfo.release_dates.results : [];
    for (const row of list) {
      const cc = String((row && row.iso_3166_1) || "").toUpperCase();
      const rels = row && Array.isArray(row.release_dates) ? row.release_dates : [];
      for (const r of rels) {
        if (r && r.certification && String(r.certification).trim()) {
          entries.push({ cc, label: String(r.certification).trim() });
        }
      }
    }
  }

  // 1. US priority (strictest non-null if multiple)
  const usValid = entries
    .filter((e) => e.cc === "US")
    .map((e) => ({ cert: e.label, age: ratingAge("us", e.label) }))
    .filter((e) => e.age !== null);
  if (usValid.length) {
    usValid.sort((a, b) => b.age - a.age);
    return { cert: usValid[0].cert, ageRating: usValid[0].age };
  }

  // 2. GB priority
  const gbValid = entries
    .filter((e) => e.cc === "GB")
    .map((e) => ({ cert: e.label, age: ratingAge("uk", e.label) }))
    .filter((e) => e.age !== null);
  if (gbValid.length) {
    gbValid.sort((a, b) => b.age - a.age);
    return { cert: gbValid[0].cert, ageRating: gbValid[0].age };
  }

  // 3. Strictest other country
  const otherValid = entries
    .filter((e) => e.cc !== "US" && e.cc !== "GB")
    .map((e) => ({ cert: e.label, age: ratingAge("other", e.label) }))
    .filter((e) => e.age !== null);
  if (otherValid.length) {
    otherValid.sort((a, b) => b.age - a.age);
    return { cert: otherValid[0].cert, ageRating: otherValid[0].age };
  }

  return { cert: null, ageRating: null };
}

// ============================================================================
// Fail-Closed Kids Safety (1:1 with CatalogScoringSpec.lean Section 5)
// ============================================================================

export function computeKidsMeta({
  media = "movie",
  isAdult = false,
  genreIds = [],
  ageRating = null,
  anilistBlocked = false,
} = {}) {
  const gids = (Array.isArray(genreIds) ? genreIds : []).map(Number).filter((n) => Number.isInteger(n) && n > 0);
  const bannedSet = media === "tv" ? KIDS_BANNED_TV_GENRES : KIDS_BANNED_FILM_GENRES;
  const hasBanned = gids.some((g) => bannedSet.has(g));
  const hasGrown = gids.some((g) => GROWN_GENRES.has(g));
  const hasKidEvidence = gids.some((g) => KID_EVIDENCE_GENRES.has(g));

  const kidsBlocked = !!isAdult || !!anilistBlocked || hasBanned;
  const unratedKidsSafe = !kidsBlocked && !hasGrown && hasKidEvidence;
  const hasAge = typeof ageRating === "number" && Number.isInteger(ageRating) && ageRating >= 0;
  const age = hasAge ? ageRating : null;
  const kidsSafe = !kidsBlocked && (age !== null ? age <= 12 : unratedKidsSafe);

  return {
    kidsBlocked,
    unratedKidsSafe,
    kidsSafe,
    ageRating: age,
  };
}

export function allowedForKidsAge(maxAge, kidsMeta) {
  if (!kidsMeta || kidsMeta.kidsBlocked) return false;
  if (typeof kidsMeta.ageRating === "number" && Number.isInteger(kidsMeta.ageRating) && kidsMeta.ageRating >= 0) {
    return kidsMeta.ageRating <= maxAge;
  }
  return !!kidsMeta.unratedKidsSafe;
}

// ============================================================================
// AniList Season-to-Parent Rollup (1:1 with CatalogScoringSpec.lean Section 6)
// ============================================================================

// Accepts tag strings or `{ tag }` / `{ name }` objects.
export function hasExplicitAnimeAdultTag(tags) {
  if (!Array.isArray(tags)) return false;
  return tags.some((t) => {
    const raw = t && typeof t === "object" ? (t.tag ?? t.name) : t;
    return EXPLICIT_ANIME_ADULT_TAGS.has(String(raw || "").toLowerCase().trim());
  });
}

// Adult detection (1:1 with CatalogScoringSpec.lean `seasonIsAdult` / `rollupIsAdult`): checks `isAdult`,
// "Hentai" genre, and all raw season tags (including spoiler/low-rank explicit adult tags).
export function isAniSeasonAdult(season) {
  if (!season || typeof season !== "object") return false;
  if (season.isAdult) return true;
  if (Array.isArray(season.genres) && season.genres.some((g) => String(g || "").toLowerCase().trim() === "hentai")) {
    return true;
  }
  return hasExplicitAnimeAdultTag(season.tags);
}

export function isAniSeasonBlocked(season) {
  if (!season || typeof season !== "object") return false;
  if (isAniSeasonAdult(season)) return true;
  if (Array.isArray(season.genres) && season.genres.some((g) => ANILIST_BLOCKED_GENRES.has(String(g || "").toLowerCase().trim()))) {
    return true;
  }
  // Check ALL tags (including isMediaSpoiler === true!) for fail-closed kids blocking
  if (Array.isArray(season.tags) && season.tags.some((t) => ANILIST_BLOCKED_TAGS.has(String((t && t.name) || "").toLowerCase().trim()))) {
    return true;
  }
  return false;
}

// Sticky, fail-closed adult flag: any source marking the title adult (or a previous build having done so) keeps it adult.
export function computeIsAdult({ tmdbIsAdult = false, imdbIsAdult = false, animeIsAdult = false, isAnime = false, tags = [], prevIsAdult = false } = {}) {
  return Boolean(tmdbIsAdult || imdbIsAdult || animeIsAdult || (isAnime && hasExplicitAnimeAdultTag(tags)) || prevIsAdult);
}

export function rollupAnimeSeasons(seasons) {
  let maxVotes = 0;
  let weightedSum = 0;
  let voteDenom = 0;
  let blocked = false;
  let isAdult = false;
  const genres = new Set();
  const studios = new Set();
  let primaryId = null;
  let primaryVotes = -1;
  let primary = null;

  for (const s of Array.isArray(seasons) ? seasons : []) {
    if (!s || typeof s !== "object") continue;
    const votes = Math.max(0, Math.floor(Number(s.votes) || 0));
    const scoreMilli = clampMilli(s.scoreMilli);
    if (votes > maxVotes) maxVotes = votes;
    if (votes > primaryVotes && Number(s.id) > 0) {
      primaryVotes = votes;
      primaryId = Number(s.id);
      primary = s;
    }
    if (scoreMilli > 0 && votes > 0) {
      weightedSum += votes * scoreMilli;
      voteDenom += votes;
    }
    if (isAniSeasonBlocked(s)) blocked = true;
    if (isAniSeasonAdult(s)) isAdult = true;
    for (const g of Array.isArray(s.genres) ? s.genres : []) {
      const clean = String(g || "").trim();
      if (clean) genres.add(clean);
    }
  }

  // The main entry's studios lead: a long show that changed studios is known by the one of its main season.
  for (const s of [primary, ...(Array.isArray(seasons) ? seasons : [])]) {
    for (const st of s && Array.isArray(s.studios) ? s.studios : []) {
      const clean = String(st || "").trim();
      if (clean) studios.add(clean);
    }
  }

  // Tags come from the main entry only (CatalogScoringSpec.lean `rollupVisibleTags`, REV 173): a later arc's
  // "Philosophy" or a film's "Time Manipulation" doesn't describe the whole title. Spoilers and ranks under 60
  // are left out; kids blocking above still reads every entry.
  const visibleTags = new Map(); // low -> { name, rank }
  for (const t of primary && Array.isArray(primary.tags) ? primary.tags : []) {
    if (!t || !t.name) continue;
    if (t.isSpoiler || t.isMediaSpoiler) continue;
    const rank = Math.floor(Number(t.rank) || 0);
    if (rank < 60) continue;
    const name = String(t.name).trim();
    const low = name.toLowerCase();
    const prev = visibleTags.get(low);
    if (!prev || rank > prev.rank) visibleTags.set(low, { name, rank });
  }

  const scoreMilli = voteDenom === 0 ? 0 : Math.floor(weightedSum / voteDenom);
  const sortedTags = [...visibleTags.values()].sort((a, b) => b.rank - a.rank);

  return {
    anilistId: primaryId,
    alR: scoreMilli > 0 ? scoreMilli : null,
    alV: maxVotes,
    anilistBlocked: blocked,
    isAdult,
    genres: [...genres],
    visibleTags: sortedTags,
    studios: [...studios],
  };
}

/**
 * Quantized score bucket for delta-hash hysteresis (prevents tiny 1-2 point weekly drift
 * from triggering thousands of unnecessary D1 updates).
 */
export function quantizeScore(val, step = 3) {
  const n = Math.floor(Number(val) || 0);
  return Math.floor(n / step) * step;
}
