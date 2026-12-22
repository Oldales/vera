// Catalog Worker query parameter parsers, audience SQL guards, FTS5 sanitizer, and SQL query builder.

import {
  CANONICAL_SOURCE_MATERIALS,
  SUBGENRE_BITS,
  decodeAwardsMask,
  decodeSubgenreMasks,
  encodeAwardsMask,
  encodeMediaGenreMasks,
  encodeSubgenreMasks,
} from "../catalog-shared/taxonomy.mjs";
import { AWARD_GROUPS, RATED_AWARD_MAX, RATED_AWARD_STEP } from "../catalog-shared/scoring.mjs";

const RECENT_THEATRICAL_DAYS = 90;
const GEM_MIN_AGE_DAYS = 365;
const MAX_D1_BIND_PARAMS = 90; // Cloudflare D1 hard cap is 100 bound params per statement
const CJK_RE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const FTS_OPERATORS = new Set(["AND", "OR", "NOT", "NEAR"]);

/**
 * Audience restriction, 1:1 with CatalogNeighborSpec.filterNeighborsForAudience and
 * neighbors.mjs `neighborAllowedForMaxAge`: a stored rating counts only when it is a
 * non-negative integer; anything else falls back to unrated-kids-safe evidence.
 */
export const ADULT_SAFE_SQL = "t.is_adult = 0";
export const MAX_AGE_SQL = "t.is_adult = 0 AND t.kids_blocked = 0 AND (CASE WHEN t.age_rating IS NOT NULL AND t.age_rating >= 0 "
  + "AND t.age_rating = CAST(t.age_rating AS INTEGER) THEN t.age_rating <= ? ELSE t.unrated_kids_safe = 1 END)";
export const KIDS_SAFE_SQL = "t.is_adult = 0 AND t.kids_blocked = 0 AND t.kids_safe = 1";

/** 1:1 JS audience predicate matching `MAX_AGE_SQL` / `KIDS_SAFE_SQL` / `ADULT_SAFE_SQL` and `CatalogScoringSpec.allowedForAudience`. */
export function matchesAudienceMeta(
  { isAdult = 0, kidsBlocked, kidsSafe: rowKidsSafe, unratedKidsSafe, ageRating },
  { kidsSafe = false, maxAge = null, includeAdult = false } = {},
) {
  if (maxAge !== null) {
    if (Number(isAdult) === 1 || Number(kidsBlocked) !== 0) return false;
    if (ageRating !== null && ageRating !== undefined && Number.isInteger(Number(ageRating)) && Number(ageRating) >= 0) {
      return Number(ageRating) <= maxAge;
    }
    return Number(unratedKidsSafe) === 1;
  }
  if (kidsSafe) {
    return Number(isAdult) === 0 && Number(kidsBlocked) === 0 && Number(rowKidsSafe) === 1;
  }
  return includeAdult ? true : Number(isAdult) === 0;
}

// Highest Rated key = score + 3 * min(ceremonies, 3) (CatalogScoringSpec.lean section 4b `ratedKey`).
const RATED_KEY_SQL = `(t.score + ${RATED_AWARD_STEP} * MIN(${RATED_AWARD_MAX}, ${
  AWARD_GROUPS.map((g) => `((t.awards_mask & ${g}) != 0)`).join(" + ")
}))`;

// Hidden Gems lists only the first title of a franchise (CatalogScoringSpec.lean `isFollowUp`).
const GEM_NOT_FOLLOW_UP_SQL = `NOT EXISTS (SELECT 1 FROM title_relations r WHERE r.from_pk = t.pk AND r.rel = 'prequel')
  AND NOT EXISTS (SELECT 1 FROM title_relations r JOIN titles o ON o.pk = r.to_pk
  WHERE r.from_pk = t.pk AND r.rel = 'collection'
  AND COALESCE(o.release_date, '9999') < COALESCE(t.release_date, '9999'))
  AND NOT EXISTS (SELECT 1 FROM title_relations r WHERE r.to_pk = t.pk AND r.from_pk != t.pk
  AND r.rel IN ('sequel', 'side_story', 'spin_off'))
  AND NOT EXISTS (SELECT 1 FROM titles o WHERE t.collection_id IS NOT NULL AND o.collection_id = t.collection_id
  AND o.pk != t.pk AND COALESCE(o.release_date, '9999') < COALESCE(t.release_date, '9999'))`;

export const SELECT_COLS = `
  t.pk, t.id, t.media, t.tmdb_id, t.imdb_id, t.anilist_id, t.tvdb_id, t.tvmaze_id,
  t.title, t.orig_title, t.year, t.decade, t.release_date, t.digital_date, t.theatrical_confirmed,
  t.runtime, t.lang, t.country, t.poster_path, t.backdrop_path, t.overview,
  t.cert, t.age_rating, t.unrated_kids_safe, t.kids_safe, t.kids_blocked, t.is_anime, t.is_adult,
  t.genre_mask, t.subgenre_lo, t.subgenre_hi, t.awards_mask, t.source_material,
  t.genre_ids, t.kw_ids,
  t.imdb_r, t.imdb_v, t.tmdb_r, t.tmdb_v, t.al_r, t.al_v, t.tvmaze_r, t.rt_critic, t.rt_audience, t.metacritic,
  t.score, t.score_conf, t.source_count, t.pop, t.gem_score,
  t.status, t.seasons, t.episodes, t.total_runtime, t.ep_avg, t.ep_consistency, t.ep_trend,
  t.collection_id, t.net, t.net_id, t.tags_text, t.creators_json
`;

export function parseCsvList(raw, maxItems = 24) {
  if (!raw || typeof raw !== "string") return [];
  const out = [];
  const seen = new Set();
  for (const part of raw.split(",")) {
    const s = part.trim();
    if (!s || seen.has(s)) continue;
    seen.add(s);
    out.push(s);
    if (out.length >= maxItems) break;
  }
  return out;
}

export function parseCsvInts(raw, maxItems = 24) {
  return parseCsvList(raw, maxItems)
    .map((x) => Number(x))
    .filter((n) => Number.isInteger(n) && n > 0);
}

export function parseIntOpt(raw, min, max) {
  if (raw === null || raw === undefined || raw === "") return null;
  const n = Number(raw);
  if (!Number.isFinite(n)) return null;
  const i = Math.floor(n);
  if (i < min || i > max) return null;
  return i;
}

export function parseIsoDate(raw) {
  if (!raw || typeof raw !== "string") return null;
  const s = raw.trim().slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null;
}

export function isoDateOffsetDays(nowMs, deltaDays) {
  const dt = new Date(nowMs + deltaDays * 86400000);
  const y = dt.getUTCFullYear();
  const m = String(dt.getUTCMonth() + 1).padStart(2, "0");
  const d = String(dt.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function parseBoolParam(raw) {
  const s = String(raw || "").toLowerCase().trim();
  return s === "1" || s === "true";
}

export function safeDecodeParam(raw) {
  try { return decodeURIComponent(raw); } catch { return null; }
}

export function safeJsonParse(raw, fallback) {
  if (typeof raw !== "string" || !raw) return fallback;
  try { return JSON.parse(raw); } catch { return fallback; }
}

/** A present `maxAge` must be an integer 0..21; anything else is refused (fail closed, never unrestricted). */
export function invalidAudienceParam(params) {
  const raw = params && params.get("maxAge");
  if (raw === null || raw === undefined) return false;
  return !/^\d{1,2}$/.test(raw) || Number(raw) > 21;
}

/** Kids/maxAge and opt-in adult answers follow live D1 and never read from or populate shared caches. */
export function isAudienceRestricted(params) {
  return !!params && (
    params.has("maxAge")
    || parseBoolParam(params.get("kidsSafe"))
    || parseBoolParam(params.get("includeAdult"))
  );
}

/**
 * Sanitizes raw user text into safe FTS5 MATCH query terms (quoted tokens only,
 * max 8 tokens, strips FTS5 boolean operators/punctuation, preserves single-character CJK tokens).
 */
export function sanitizeFtsQuery(raw, { mode = "and" } = {}) {
  if (!raw || typeof raw !== "string") return "";
  const cleaned = raw
    .normalize("NFKC")
    .replace(/[^\p{L}\p{N}\s]+/gu, " ")
    .trim();
  if (!cleaned) return "";
  const allTokens = cleaned
    .split(/\s+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2 || CJK_RE.test(t));
  const nonOps = allTokens.filter((t) => !FTS_OPERATORS.has(t));
  const tokens = (nonOps.length ? nonOps : allTokens).slice(0, 8);
  if (!tokens.length) return "";
  const quoted = tokens.map((t) => `"${t.replace(/"/g, "")}"`);
  return mode === "or" ? quoted.join(" OR ") : quoted.join(" ");
}

export function formatTitleRow(row, { includeOverview = false } = {}) {
  const genreIds = safeJsonParse(row.genre_ids, []);
  const kwIds = safeJsonParse(row.kw_ids, []);
  const creators = safeJsonParse(row.creators_json, []);
  const item = {
    id: row.imdb_id || `tmdb:${row.tmdb_id}`,
    catalogId: row.id,
    media: row.media,
    type: row.media === "tv" ? "series" : "movie",
    tmdbId: row.tmdb_id,
    imdbId: row.imdb_id || null,
    anilistId: row.anilist_id || null,
    tvdbId: row.tvdb_id || null,
    title: row.title,
    origTitle: row.orig_title || null,
    year: row.year || null,
    decade: row.decade || null,
    releaseDate: row.release_date || null,
    digitalDate: row.digital_date || null,
    theatricalConfirmed: !!row.theatrical_confirmed,
    runtime: row.runtime || null,
    lang: row.lang || null,
    country: row.country || null,
    posterPath: row.poster_path || null,
    backdropPath: row.backdrop_path || null,
    cert: row.cert || null,
    ageRating: row.age_rating !== null && row.age_rating !== undefined ? row.age_rating : null,
    kidsSafe: !!row.kids_safe,
    isAnime: !!row.is_anime,
    isAdult: !!row.is_adult,
    genreIds,
    kwIds,
    subgenres: decodeSubgenreMasks(row.subgenre_lo, row.subgenre_hi),
    awards: decodeAwardsMask(row.awards_mask),
    sourceMaterial: row.source_material || null,
    score: row.score,
    scoreConf: row.score_conf,
    sourceCount: row.source_count,
    pop: row.pop,
    gemScore: row.gem_score,
    scores: {
      imdb: row.imdb_r != null ? { r: row.imdb_r / 100, v: row.imdb_v || 0 } : null,
      tmdb: row.tmdb_r != null ? { r: row.tmdb_r / 100, v: row.tmdb_v || 0 } : null,
      al: row.al_r != null ? { r: row.al_r / 10, v: row.al_v || 0 } : null,
      tvmaze: row.tvmaze_r != null ? { r: row.tvmaze_r / 100 } : null,
      rt: row.rt_critic != null ? { critic: Math.round(row.rt_critic / 10), audience: row.rt_audience != null ? Math.round(row.rt_audience / 10) : null } : null,
      mc: row.metacritic != null ? Math.round(row.metacritic / 10) : null,
    },
    collectionId: row.collection_id || null,
    net: row.net || null,
    netId: row.net_id || null,
    creators,
    tags: row.tags_text ? row.tags_text.split(" ").filter(Boolean) : [],
    status: row.status || null,
    series: row.media === "tv" ? {
      status: row.status || null,
      seasons: row.seasons || null,
      episodes: row.episodes || null,
      totalRuntime: row.total_runtime || null,
      epAvg: row.ep_avg != null ? row.ep_avg / 100 : null,
      epConsistency: row.ep_consistency != null ? row.ep_consistency : null,
      epTrend: row.ep_trend != null ? row.ep_trend : null,
    } : null,
  };
  if (includeOverview) item.overview = row.overview || "";
  return item;
}

function appendGenrePredicates(params, media, where, args) {
  // Composite TV genres (e.g. 10765 Sci-Fi & Fantasy -> [878, 14]) match either movie genre (OR);
  // unknown explicit genre IDs fail closed (1 = 0).
  const andGenres = parseCsvInts(params.get("genres"), 8);
  if (andGenres.length) {
    const movieClauses = [];
    const movieArgs = [];
    const tvClauses = [];
    const tvArgs = [];
    let movieImpossible = false;
    let tvImpossible = false;
    for (const gid of andGenres) {
      const { movieMask, tvMask } = encodeMediaGenreMasks([gid]);
      if (movieMask) {
        movieClauses.push("(t.genre_mask & ?) != 0");
        movieArgs.push(movieMask);
      } else {
        movieImpossible = true;
      }
      if (tvMask) {
        tvClauses.push("(t.genre_mask & ?) != 0");
        tvArgs.push(tvMask);
      } else {
        tvImpossible = true;
      }
    }
    if (media === "movie") {
      if (movieImpossible || !movieClauses.length) where.push("1 = 0");
      else { where.push(`(${movieClauses.join(" AND ")})`); args.push(...movieArgs); }
    } else if (media === "tv") {
      if (tvImpossible || !tvClauses.length) where.push("1 = 0");
      else { where.push(`(${tvClauses.join(" AND ")})`); args.push(...tvArgs); }
    } else {
      const sides = [];
      if (!movieImpossible && movieClauses.length) {
        sides.push(`(t.media = 'movie' AND ${movieClauses.join(" AND ")})`);
        args.push(...movieArgs);
      }
      if (!tvImpossible && tvClauses.length) {
        sides.push(`(t.media = 'tv' AND ${tvClauses.join(" AND ")})`);
        args.push(...tvArgs);
      }
      if (!sides.length) where.push("1 = 0");
      else where.push(`(${sides.join(" OR ")})`);
    }
  }

  const anyGenres = parseCsvInts(params.get("anyGenres"), 10);
  if (anyGenres.length) {
    const { movieMask, tvMask } = encodeMediaGenreMasks(anyGenres);
    if (media === "movie") {
      if (!movieMask) where.push("1 = 0");
      else { where.push("(t.genre_mask & ?) != 0"); args.push(movieMask); }
    } else if (media === "tv") {
      if (!tvMask) where.push("1 = 0");
      else { where.push("(t.genre_mask & ?) != 0"); args.push(tvMask); }
    } else {
      const parts = [];
      if (movieMask) { parts.push("(t.media = 'movie' AND (t.genre_mask & ?) != 0)"); args.push(movieMask); }
      if (tvMask) { parts.push("(t.media = 'tv' AND (t.genre_mask & ?) != 0)"); args.push(tvMask); }
      if (!parts.length) where.push("1 = 0");
      else where.push(`(${parts.join(" OR ")})`);
    }
  }

  const excGenres = parseCsvInts(params.get("excludeGenres"), 10);
  if (excGenres.length) {
    const { movieMask, tvMask } = encodeMediaGenreMasks(excGenres);
    if (media === "movie" && movieMask) {
      where.push("(t.genre_mask & ?) = 0");
      args.push(movieMask);
    } else if (media === "tv" && tvMask) {
      where.push("(t.genre_mask & ?) = 0");
      args.push(tvMask);
    } else if (media === "all") {
      if (movieMask) { where.push("(t.media != 'movie' OR (t.genre_mask & ?) = 0)"); args.push(movieMask); }
      if (tvMask) { where.push("(t.media != 'tv' OR (t.genre_mask & ?) = 0)"); args.push(tvMask); }
    }
  }

  // Series-only exclusions (Talk/News/Soap): films are untouched under media=all.
  const excTvGenres = parseCsvInts(params.get("excludeTvGenres"), 10);
  if (excTvGenres.length && media !== "movie") {
    const { tvMask } = encodeMediaGenreMasks(excTvGenres);
    if (tvMask) {
      where.push(media === "tv" ? "(t.genre_mask & ?) = 0" : "(t.media != 'tv' OR (t.genre_mask & ?) = 0)");
      args.push(tvMask);
    }
  }
}

function appendSubgenreAndTagPredicates(params, where, args) {
  const anySubgenres = parseCsvList(params.get("subgenres"), 8).map((s) => s.toLowerCase());
  if (anySubgenres.length) {
    const { lo, hi } = encodeSubgenreMasks(anySubgenres);
    if (!lo && !hi) {
      where.push("1 = 0");
    } else {
      const tagKeys = anySubgenres.map((s) => `sub:${s}`);
      where.push(`t.pk IN (SELECT title_pk FROM title_tags WHERE tag IN (${tagKeys.map(() => "?").join(",")}))`);
      args.push(...tagKeys);
      const maskParts = [];
      if (lo) { maskParts.push("(t.subgenre_lo & ?) != 0"); args.push(lo); }
      if (hi) { maskParts.push("(t.subgenre_hi & ?) != 0"); args.push(hi); }
      where.push(`(${maskParts.join(" OR ")})`);
    }
  }

  const allSubgenres = parseCsvList(params.get("allSubgenres"), 6).map((s) => s.toLowerCase());
  if (allSubgenres.length) {
    const allKnown = allSubgenres.every((s) => Object.prototype.hasOwnProperty.call(SUBGENRE_BITS, s));
    const { lo, hi } = encodeSubgenreMasks(allSubgenres);
    if (!allKnown || (!lo && !hi)) {
      where.push("1 = 0");
    } else {
      where.push("t.pk IN (SELECT title_pk FROM title_tags WHERE tag = ?)");
      args.push(`sub:${allSubgenres[0]}`);
      if (lo) { where.push("(t.subgenre_lo & ?) = ?"); args.push(lo, lo); }
      if (hi) { where.push("(t.subgenre_hi & ?) = ?"); args.push(hi, hi); }
    }
  }

  const excSubgenres = parseCsvList(params.get("excludeSubgenres"), 10).map((s) => s.toLowerCase());
  if (excSubgenres.length) {
    const { lo, hi } = encodeSubgenreMasks(excSubgenres);
    if (lo) { where.push("(t.subgenre_lo & ?) = 0"); args.push(lo); }
    if (hi) { where.push("(t.subgenre_hi & ?) = 0"); args.push(hi); }
  }

  const incKeywords = parseCsvInts(params.get("keywords"), 10);
  if (incKeywords.length) {
    const keys = incKeywords.map((id) => `kw:${id}`);
    where.push(`t.pk IN (SELECT title_pk FROM title_tags WHERE tag IN (${keys.map(() => "?").join(",")}))`);
    args.push(...keys);
  }
  const excKeywords = parseCsvInts(params.get("excludeKeywords"), 10);
  if (excKeywords.length) {
    const keys = excKeywords.map((id) => `kw:${id}`);
    where.push(`t.pk NOT IN (SELECT title_pk FROM title_tags WHERE tag IN (${keys.map(() => "?").join(",")}))`);
    args.push(...keys);
  }

  const incTags = parseCsvList(params.get("tags"), 8).map((s) => s.toLowerCase());
  if (incTags.length) {
    where.push(`t.pk IN (SELECT title_pk FROM title_tags WHERE tag IN (${incTags.map(() => "?").join(",")}))`);
    args.push(...incTags);
  }
  const excTags = parseCsvList(params.get("excludeTags"), 8).map((s) => s.toLowerCase());
  if (excTags.length) {
    where.push(`t.pk NOT IN (SELECT title_pk FROM title_tags WHERE tag IN (${excTags.map(() => "?").join(",")}))`);
    args.push(...excTags);
  }
}

function appendPeoplePredicates(params, where, args) {
  const person = (params.get("person") || "").trim();
  if (person) {
    const pid = person.startsWith("p:") ? person : (/^\d+$/.test(person) ? `p:${person}` : null);
    if (pid) {
      where.push("t.pk IN (SELECT title_pk FROM title_people WHERE person_id = ?)");
      args.push(pid);
    }
  }
  const company = (params.get("company") || "").trim();
  if (company) {
    const cid = company.startsWith("c:") ? company : (/^\d+$/.test(company) ? `c:${company}` : null);
    if (cid) {
      where.push("t.pk IN (SELECT title_pk FROM title_people WHERE person_id = ? AND role = 'company')");
      args.push(cid);
    }
  }
  const network = (params.get("network") || "").trim();
  if (network) {
    const nid = network.startsWith("n:") ? network : (/^\d+$/.test(network) ? `n:${network}` : null);
    if (nid) {
      where.push("t.pk IN (SELECT title_pk FROM title_people WHERE person_id = ? AND role = 'network')");
      args.push(nid);
    }
  }
  const studio = (params.get("studio") || "").trim();
  if (studio) {
    if (/^[cn]:\d+$/.test(studio)) {
      where.push("t.pk IN (SELECT title_pk FROM title_people WHERE person_id = ?)");
      args.push(studio);
    } else if (/^\d+$/.test(studio)) {
      where.push("t.pk IN (SELECT title_pk FROM title_people WHERE person_id IN (?, ?))");
      args.push(`c:${studio}`, `n:${studio}`);
    } else {
      where.push("t.pk IN (SELECT title_pk FROM title_people WHERE role IN ('company','network') AND name = ? COLLATE NOCASE)");
      args.push(studio);
    }
  }
}

/**
 * Shared filter predicates without ordering or paging, used by `/v1/query`,
 * `/v1/moods/search`, and `/v1/for-you/search` hydration.
 */
export function buildCatalogPredicates(params, nowMs = Date.now(), { ftsMode = "and" } = {}) {
  const where = [];
  const args = [];
  const joins = [];

  const mediaRaw = String(params.get("media") || "all").toLowerCase().trim();
  const media = mediaRaw === "movie" || mediaRaw === "tv" ? mediaRaw : "all";
  if (media !== "all") {
    where.push("t.media = ?");
    args.push(media);
  }

  const ftsQuery = sanitizeFtsQuery(params.get("q") || "", { mode: ftsMode });
  if (ftsQuery) {
    where.push("titles_fts MATCH ?");
    args.push(ftsQuery);
  }

  const maxAge = parseIntOpt(params.get("maxAge"), 0, 21);
  const kidsSafe = parseBoolParam(params.get("kidsSafe"));
  const includeAdult = parseBoolParam(params.get("includeAdult"));
  if (maxAge !== null) {
    where.push(MAX_AGE_SQL);
    args.push(maxAge);
  } else if (kidsSafe) {
    where.push(KIDS_SAFE_SQL);
  } else if (!includeAdult) {
    where.push(ADULT_SAFE_SQL);
  }

  const isAnimeParam = params.get("isAnime");
  if (parseBoolParam(isAnimeParam)) where.push("t.is_anime = 1");
  else if (isAnimeParam === "0" || isAnimeParam === "false") where.push("t.is_anime = 0");

  if (parseBoolParam(params.get("hasImdb"))) {
    where.push("t.imdb_id IS NOT NULL");
  }

  appendGenrePredicates(params, media, where, args);
  appendSubgenreAndTagPredicates(params, where, args);

  // Languages (`"other"` = NOT IN ('en','ja','ko'))
  const langs = parseCsvList(params.get("languages"), 8).map((s) => s.toLowerCase());
  if (langs.length) {
    const hasOther = langs.includes("other");
    const explicit = langs.filter((l) => l !== "other" && /^[a-z]{2,3}$/.test(l));
    if (hasOther && explicit.length) {
      where.push(`(t.lang IN (${explicit.map(() => "?").join(",")}) OR (t.lang IS NOT NULL AND t.lang NOT IN ('en','ja','ko')))`);
      args.push(...explicit);
    } else if (hasOther) {
      where.push("(t.lang IS NOT NULL AND t.lang NOT IN ('en','ja','ko'))");
    } else if (explicit.length) {
      where.push(`t.lang IN (${explicit.map(() => "?").join(",")})`);
      args.push(...explicit);
    }
  }

  // Decades (decade=1900 means year < 1930)
  const decades = parseCsvInts(params.get("decades"), 20);
  if (decades.length) {
    const hasClassic = decades.includes(1900);
    const std = decades.filter((d) => d !== 1900 && d >= 1930 && d <= 2090);
    const dParts = [];
    if (hasClassic) dParts.push("(t.year IS NOT NULL AND t.year < 1930)");
    if (std.length) {
      dParts.push(`t.decade IN (${std.map(() => "?").join(",")})`);
      args.push(...std);
    }
    if (dParts.length) where.push(`(${dParts.join(" OR ")})`);
  }

  const yearMin = parseIntOpt(params.get("yearMin"), 1880, 2100);
  if (yearMin !== null) { where.push("t.year >= ?"); args.push(yearMin); }
  const yearMax = parseIntOpt(params.get("yearMax"), 1880, 2100);
  if (yearMax !== null) { where.push("t.year <= ?"); args.push(yearMax); }

  const releasedAfter = parseIsoDate(params.get("releasedAfter"));
  if (releasedAfter) { where.push("t.release_date >= ?"); args.push(releasedAfter); }
  const releasedBefore = parseIsoDate(params.get("releasedBefore"));
  if (releasedBefore) { where.push("t.release_date <= ?"); args.push(releasedBefore); }

  // Digital / online release filter (1:1 parity with TitleMetadataSpec.classifyMovieRelease).
  // Canceled TV series already aired and remain streamable online.
  if (parseBoolParam(params.get("digitalOnly"))) {
    const today = isoDateOffsetDays(nowMs, 0);
    const theatricalCutoff = isoDateOffsetDays(nowMs, -RECENT_THEATRICAL_DAYS);
    const movieClause = `(t.media = 'movie' AND (`
      + `(t.digital_date IS NOT NULL AND t.digital_date <= ?)`
      + ` OR (t.digital_date IS NULL AND LOWER(COALESCE(t.status, '')) NOT IN ('canceled','cancelled','rumored','planned','in production','post production')`
      + ` AND t.release_date IS NOT NULL AND t.release_date <= ?`
      + ` AND NOT (t.theatrical_confirmed = 1 AND t.release_date >= ?))`
      + `))`;
    const tvClause = `(t.media = 'tv' AND t.release_date IS NOT NULL AND t.release_date <= ? AND LOWER(COALESCE(t.status, '')) NOT IN ('planned','in production','in_production','rumored'))`;
    if (media === "movie") {
      where.push(movieClause);
      args.push(today, today, theatricalCutoff);
    } else if (media === "tv") {
      where.push(tvClause);
      args.push(today);
    } else {
      where.push(`(${movieClause} OR ${tvClause})`);
      args.push(today, today, theatricalCutoff, today);
    }
  }

  const minScore = parseIntOpt(params.get("minScore"), 0, 1000);
  if (minScore !== null) { where.push("t.score >= ?"); args.push(minScore); }
  const minConf = parseIntOpt(params.get("minConf"), 0, 1000);
  if (minConf !== null) { where.push("t.score_conf >= ?"); args.push(minConf); }
  const maxPop = parseIntOpt(params.get("maxPop"), 0, 1000);
  if (maxPop !== null) { where.push("t.pop <= ?"); args.push(maxPop); }
  const runtimeMin = parseIntOpt(params.get("runtimeMin"), 1, 1000);
  if (runtimeMin !== null) { where.push("t.runtime >= ?"); args.push(runtimeMin); }
  const runtimeMax = parseIntOpt(params.get("runtimeMax"), 1, 1000);
  if (runtimeMax !== null) { where.push("t.runtime IS NOT NULL AND t.runtime <= ?"); args.push(runtimeMax); }
  const maxTotalRuntime = parseIntOpt(params.get("maxTotalRuntime"), 1, 100000);
  if (maxTotalRuntime !== null) {
    where.push("t.total_runtime IS NOT NULL AND t.total_runtime <= ?");
    args.push(maxTotalRuntime);
  }

  const statuses = parseCsvList(params.get("status"), 6).map((s) => s.toLowerCase());
  if (statuses.length) {
    where.push(`LOWER(t.status) IN (${statuses.map(() => "?").join(",")})`);
    args.push(...statuses);
  }

  const awards = parseCsvList(params.get("awards"), 12);
  if (awards.length) {
    const mask = encodeAwardsMask(awards);
    if (mask) { where.push("(t.awards_mask & ?) != 0"); args.push(mask); }
    else { where.push("1 = 0"); }
  }

  const sourceMaterials = parseCsvList(params.get("sourceMaterial"), 8).map((s) => s.toLowerCase());
  if (sourceMaterials.length) {
    const validSources = sourceMaterials.filter((s) => CANONICAL_SOURCE_MATERIALS.includes(s));
    if (validSources.length) {
      where.push(`t.source_material IN (${validSources.map(() => "?").join(",")})`);
      args.push(...validSources);
    } else {
      where.push("1 = 0");
    }
  }

  appendPeoplePredicates(params, where, args);

  const gemsOnly = String(params.get("sort") || "").toLowerCase().trim() === "gem" || parseBoolParam(params.get("gems"));
  if (gemsOnly) {
    where.push("t.gem_score > 0");
    // Unary `+` keeps SQLite on idx_titles_gem / idx_titles_media_gem instead of scanning idx_titles_media_release.
    where.push("t.release_date IS NOT NULL AND +t.release_date <= ?");
    args.push(isoDateOffsetDays(nowMs, -GEM_MIN_AGE_DAYS));
    where.push(GEM_NOT_FOLLOW_UP_SQL);
  }

  return { where, args, joins, ftsQuery, minConf, gemsOnly };
}

export function buildCatalogQuery(params, nowMs = Date.now(), { ftsMode = "and" } = {}) {
  const { where, args, joins, ftsQuery, minConf, gemsOnly } = buildCatalogPredicates(params, nowMs, { ftsMode });

  const sort = String(params.get("sort") || "score").toLowerCase().trim();
  const dirRaw = String(params.get("dir") || "").toLowerCase().trim();
  const dir = dirRaw === "asc" || dirRaw === "desc" ? dirRaw : (sort === "az" ? "asc" : "desc");
  const sqlDir = dir === "asc" ? "ASC" : "DESC";

  // Confidence floor on Highest Rated prevents low-vote outliers from topping unfiltered sorts.
  if (sort === "score" && minConf === null && !ftsQuery && !gemsOnly && !params.get("allowLowConf")) {
    where.push("t.score_conf >= 300");
  }
  if (sort === "ep_avg") {
    where.push("t.media = 'tv' AND t.ep_avg IS NOT NULL");
  }
  if (sort === "ep_consistency") {
    where.push("t.media = 'tv' AND t.ep_consistency IS NOT NULL");
  }

  let orderBy;
  switch (sort) {
    case "popular":
      orderBy = `t.pop ${sqlDir}, t.score DESC, t.pk ${sqlDir}`;
      break;
    case "newest":
      if (dir === "asc") where.push("t.release_date IS NOT NULL");
      orderBy = `t.release_date ${sqlDir}, t.pk ${dir === "asc" ? "DESC" : "ASC"}`;
      break;
    case "gem":
      orderBy = `t.gem_score ${sqlDir}, t.pk ${dir === "asc" ? "DESC" : "ASC"}`;
      break;
    case "ep_avg":
      orderBy = `t.ep_avg ${sqlDir}, t.score DESC, t.pk ${sqlDir}`;
      break;
    case "ep_consistency":
      orderBy = `t.ep_consistency ${sqlDir}, t.ep_avg DESC, t.pk ${sqlDir}`;
      break;
    case "az":
      orderBy = `t.title COLLATE NOCASE ${sqlDir}, t.pk ${sqlDir}`;
      break;
    case "score":
    default:
      orderBy = ftsQuery && ftsMode === "or"
        ? `bm25(titles_fts) ASC, t.score DESC, t.pk ${sqlDir}`
        : `${RATED_KEY_SQL} ${sqlDir}, t.score ${sqlDir}, t.score_conf ${sqlDir}, t.pk ${sqlDir}`;
      break;
  }

  const page = parseIntOpt(params.get("page"), 1, 50) || 1;
  const limit = parseIntOpt(params.get("limit"), 1, 60) || 24;
  const offset = (page - 1) * limit;

  const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";
  const joinSql = joins.join(" ");
  // Pin FTS5 as the outer driver via CROSS JOIN when `q` is present so range filters never trigger a nested-loop FTS scan.
  const fromSql = ftsQuery ? "FROM titles_fts CROSS JOIN titles t ON t.pk = titles_fts.rowid" : "FROM titles t";
  const sql = `SELECT ${SELECT_COLS} ${fromSql} ${joinSql} ${whereSql} ORDER BY ${orderBy} LIMIT ? OFFSET ?`;
  args.push(limit + 1, offset);

  if (args.length > MAX_D1_BIND_PARAMS) {
    return { error: "Too many filter parameters", status: 400 };
  }

  return { sql, args, page, limit, sort, dir, gemsOnly };
}
