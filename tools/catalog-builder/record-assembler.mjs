// Canonical catalog record assembly and pre-deploy SQLite validation gate.

import {
  encodeAwardsMask,
  encodeGenreMask,
  encodeSubgenreMasks,
  matchTitleSubgenres,
  normalizeTagToken,
  titleId,
  titlePk,
} from "../catalog-shared/taxonomy.mjs";
import { awardCeremonies, computeGemScore, computeIsAdult, computeKidsMeta, scoreTitle, solidRatings } from "../catalog-shared/scoring.mjs";
import { inferSourceMaterial } from "./sources/wikidata.mjs";

function collectTagsAndSubgenres({ tmdb, imdb, anime, tvmaze, prevTags, isDaily, isMiniseries }) {
  const tagMap = new Map();
  const preservedSubgenres = new Set();
  const addTag = (rawTag, source, weight) => {
    const clean = normalizeTagToken(rawTag);
    if (!clean || clean.length < 2 || clean.length > 40) return;
    const prev = tagMap.get(clean);
    if (!prev || weight > prev.weight) tagMap.set(clean, { tag: clean, source, weight });
  };

  if (isDaily && Array.isArray(prevTags)) {
    for (const pt of prevTags) {
      if (!pt || !pt.tag) continue;
      if (pt.tag.startsWith("sub:")) {
        preservedSubgenres.add(pt.tag.slice(4));
      } else if (!pt.tag.startsWith("kw:") && pt.source !== "tmdb") {
        addTag(pt.tag, pt.source || "prev", Number(pt.weight) || 75);
      }
    }
  }

  const tmdbKwIds = [];
  for (const kw of tmdb.keywords || []) {
    if (kw.id > 0) tmdbKwIds.push(kw.id);
    addTag(kw.name, "tmdb", 85);
  }
  if (anime && Array.isArray(anime.visibleTags)) {
    for (const t of anime.visibleTags) addTag(t.name, "anilist", Math.min(100, t.rank));
  }
  if (anime && Array.isArray(anime.genres)) {
    for (const g of anime.genres) addTag(g, "anilist", 80);
  }
  if (tvmaze && Array.isArray(tvmaze.genres)) {
    for (const g of tvmaze.genres) addTag(g, "tvmaze", 70);
  }
  if (imdb && Array.isArray(imdb.imdbGenres)) {
    for (const g of imdb.imdbGenres) addTag(g, "imdb", 70);
  }

  const topNormalTags = [...tagMap.values()]
    .sort((a, b) => (b.weight - a.weight) || (a.tag < b.tag ? -1 : 1))
    .slice(0, 15);

  // Exclude normalized TMDB keyword copies so a single keyword cannot double-count as two weak cues.
  const kwTokens = new Set((tmdb.keywords || []).map((k) => normalizeTagToken(k.name)));
  const matchedSub = matchTitleSubgenres({
    tmdbKeywordIds: tmdbKwIds,
    tagStrings: [...topNormalTags.map((t) => t.tag).filter((t) => !kwTokens.has(t)), ...(tmdb.keywords || []).map((k) => k.name)],
    anilistGenres: (anime && anime.genres) || [],
    anilistTags: (anime && Array.isArray(anime.visibleTags) ? anime.visibleTags.map((t) => t.name) : []),
    isMiniseries,
    tmdbKeywords: tmdb.keywords || [],
  });
  const subgenres = [...new Set([...matchedSub, ...preservedSubgenres])].sort();

  const dbTags = [...topNormalTags];
  for (const sg of subgenres) dbTags.push({ tag: `sub:${sg}`, source: "compiled", weight: 100 });
  const uniqueKwIds = [...new Set(tmdbKwIds)].slice(0, 20);
  for (const kwId of uniqueKwIds.slice(0, 12)) {
    dbTags.push({ tag: `kw:${kwId}`, source: "tmdb_kw", weight: 90 });
  }
  dbTags.sort((a, b) => (a.tag < b.tag ? -1 : a.tag > b.tag ? 1 : 0));

  const tagsText = [...new Set([
    ...topNormalTags.map((t) => t.tag),
    ...subgenres,
  ])].join(" ");

  return { tmdbKwIds, uniqueKwIds, subgenres, dbTags, tagsText };
}

/**
 * Merges TMDB + IMDb + AniList + TVmaze + Wikidata into one canonical catalog record ready for D1 & delta diff.
 */
export function assembleCatalogRecord({
  tmdb,
  imdb = null,
  anime = null,
  tvmaze = null,
  wdAwards = null,
  wdSource = null,
  prevRow = null,
  prevTags = null,
  prevRelations = null,
  isDaily = false,
  nowMs = Date.now(),
}) {
  const media = tmdb.media;
  const pk = titlePk(media, tmdb.tmdbId);
  const id = titleId(media, tmdb.tmdbId);

  const imdbId = tmdb.imdbId || (imdb && imdb.imdbId) || (anime && anime.imdbId) || (tvmaze && tvmaze.imdbId) || (isDaily && prevRow && prevRow.imdb_id) || null;
  const anilistId = (anime && anime.anilistId) || (isDaily && prevRow && prevRow.anilist_id) || null;
  const tvdbId = tmdb.tvdbId || (anime && anime.tvdbId) || (tvmaze && tvmaze.tvdbId) || (isDaily && prevRow && prevRow.tvdb_id) || null;
  const tvmazeId = (tvmaze && tvmaze.tvmazeId) || (isDaily && prevRow && prevRow.tvmaze_id) || null;
  const malId = (anime && anime.malId) || (isDaily && prevRow && prevRow.mal_id) || null;

  const isAnime = !!(tmdb.isAnime || anime || (isDaily && prevRow && prevRow.is_anime));
  const isMiniseries = !!(tmdb.isMiniseries || (imdb && imdb.isMiniseries) || (isDaily && prevRow && prevRow.status === "miniseries"));

  const imdbR = (imdb && imdb.imdbR != null) ? imdb.imdbR : (isDaily && prevRow && prevRow.imdb_r != null ? prevRow.imdb_r : null);
  const imdbV = (imdb && imdb.imdbV != null) ? imdb.imdbV : (isDaily && prevRow && prevRow.imdb_v != null ? prevRow.imdb_v : 0);
  const tmdbR = tmdb.tmdbR != null ? tmdb.tmdbR : (isDaily && prevRow && prevRow.tmdb_r != null ? prevRow.tmdb_r : null);
  const tmdbV = tmdb.tmdbV || (isDaily && prevRow && prevRow.tmdb_v) || 0;
  const alR = (anime && anime.alR != null) ? anime.alR : (isDaily && prevRow && prevRow.al_r != null ? prevRow.al_r : null);
  const alV = (anime && anime.alV != null) ? anime.alV : (isDaily && prevRow && prevRow.al_v != null ? prevRow.al_v : 0);
  const tvmazeR = (tvmaze && tvmaze.tvmazeR != null) ? tvmaze.tvmazeR : (isDaily && prevRow && prevRow.tvmaze_r != null ? prevRow.tvmaze_r : null);
  const rtCritic = (prevRow && prevRow.rt_critic != null) ? prevRow.rt_critic : null;
  const rtAudience = (prevRow && prevRow.rt_audience != null) ? prevRow.rt_audience : null;
  const metacritic = (prevRow && prevRow.metacritic != null) ? prevRow.metacritic : null;

  const scored = scoreTitle({
    media,
    isAnime,
    imdbR, imdbV,
    tmdbR, tmdbV, tmdbPop: tmdb.tmdbPop,
    alR, alV,
    tvmazeR,
    rtCritic,
    metacritic,
  });

  const { tmdbKwIds, uniqueKwIds, subgenres, dbTags, tagsText } = collectTagsAndSubgenres({
    tmdb, imdb, anime, tvmaze, prevTags, isDaily, isMiniseries,
  });

  const genreMask = encodeGenreMask(tmdb.genreIds);
  const { lo: subgenreLo, hi: subgenreHi } = encodeSubgenreMasks(subgenres);
  // 1:1 with CatalogNeighborSpec.mergeAwardsMask: monotone OR preserves prior awards if SPARQL skips.
  const prevAwardsMask = (prevRow && Number(prevRow.awards_mask)) || 0;
  const freshAwardsMask = wdAwards ? encodeAwardsMask([...wdAwards]) : 0;
  const awardsMask = prevAwardsMask | freshAwardsMask;
  const gemScore = computeGemScore({
    score: scored.score,
    conf: scored.scoreConf,
    pop: scored.pop,
    year: tmdb.year || (imdb && imdb.year) || null,
    isTv: media === "tv",
    genres: tmdb.genreIds,
    solid: solidRatings(media === "tv", { imdbR, imdbV, tmdbR, tmdbV, alR, alV }),
    ceremonies: awardCeremonies(awardsMask),
  });
  const sourceMaterial = inferSourceMaterial({
    anilistSource: anime && anime.source,
    tmdbKeywordIds: tmdbKwIds,
    wikidataSource: wdSource,
    prevSource: prevRow && prevRow.source_material,
    preferPrev: !!(isDaily && !(anime && anime.source) && prevRow && prevRow.anilist_id),
  });

  // Fail-closed kids & adult safety (CatalogScoringSpec.lean): never drop weekly flags in daily mode.
  // Check raw TMDB keywords alongside dbTags so the 15-tag display cap never drops an explicit adult keyword.
  const isAdult = computeIsAdult({
    tmdbIsAdult: !!tmdb.isAdult,
    imdbIsAdult: !!(imdb && imdb.isAdult),
    animeIsAdult: !!(anime && anime.isAdult),
    isAnime,
    tags: [...(tmdb.keywords || []), ...dbTags],
    prevIsAdult: !!(isDaily && prevRow && prevRow.is_adult),
  });
  const anilistBlocked = !!(anime && anime.anilistBlocked) || (isDaily && prevRow ? !!prevRow.kids_blocked : false);
  const kidsMeta = computeKidsMeta({
    media,
    isAdult,
    genreIds: tmdb.genreIds,
    ageRating: tmdb.ageRating,
    anilistBlocked,
  });

  const epStats = (imdb && imdb.epStats) || null;
  const status = isMiniseries
    ? "miniseries"
    : (tmdb.status || (tvmaze && tvmaze.status) || (isDaily && prevRow && prevRow.status) || null);
  const seasons = (tmdb.seasons || (epStats && epStats.seasons) || (isDaily && prevRow && prevRow.seasons)) || null;
  const episodes = (tmdb.episodes || (epStats && epStats.episodes) || (isDaily && prevRow && prevRow.episodes)) || null;
  const runtime = tmdb.runtime || (imdb && imdb.runtime) || (tvmaze && tvmaze.runtime) || (isDaily && prevRow && prevRow.runtime) || null;
  const totalRuntime = media === "tv" && runtime && episodes ? runtime * episodes : (media === "movie" ? runtime : null);
  const epAvg = epStats && epStats.epAvg != null ? epStats.epAvg : (isDaily && prevRow && prevRow.ep_avg != null ? prevRow.ep_avg : null);
  const epConsistency = epStats && epStats.epConsistency != null ? epStats.epConsistency : (isDaily && prevRow && prevRow.ep_consistency != null ? prevRow.ep_consistency : null);
  const epTrend = epStats && epStats.epTrend != null ? epStats.epTrend : (isDaily && prevRow && prevRow.ep_trend != null ? prevRow.ep_trend : null);

  const initialRelations = isDaily && Array.isArray(prevRelations)
    ? prevRelations.map((r) => ({ toPk: Number(r.to_pk), rel: r.rel, ord: Number(r.ord) || 0 })).filter((r) => Number.isInteger(r.toPk) && r.toPk > 0)
    : [];

  const rec = {
    pk,
    id,
    media,
    tmdb_id: tmdb.tmdbId,
    imdb_id: imdbId,
    anilist_id: anilistId,
    tvdb_id: tvdbId,
    tvmaze_id: tvmazeId,
    mal_id: malId,
    title: tmdb.title,
    orig_title: tmdb.origTitle,
    year: tmdb.year || (imdb && imdb.year) || null,
    decade: tmdb.decade || (imdb && imdb.year ? (imdb.year < 1930 ? 1900 : Math.floor(imdb.year / 10) * 10) : null),
    release_date: tmdb.releaseDate,
    digital_date: tmdb.digitalDate,
    theatrical_confirmed: tmdb.theatricalConfirmed ? 1 : 0,
    runtime,
    lang: tmdb.lang,
    country: tmdb.country,
    poster_path: tmdb.posterPath,
    backdrop_path: tmdb.backdropPath,
    overview: tmdb.overview || "",
    cert: tmdb.cert,
    age_rating: kidsMeta.ageRating,
    unrated_kids_safe: kidsMeta.unratedKidsSafe ? 1 : 0,
    kids_safe: kidsMeta.kidsSafe ? 1 : 0,
    kids_blocked: kidsMeta.kidsBlocked ? 1 : 0,
    is_anime: isAnime ? 1 : 0,
    is_adult: isAdult ? 1 : 0,
    genre_mask: genreMask,
    subgenre_lo: subgenreLo,
    subgenre_hi: subgenreHi,
    awards_mask: awardsMask,
    source_material: sourceMaterial,
    genre_ids: JSON.stringify(tmdb.genreIds),
    kw_ids: JSON.stringify(uniqueKwIds),
    imdb_r: imdbR,
    imdb_v: imdbV,
    tmdb_r: tmdbR,
    tmdb_v: tmdbV,
    al_r: alR,
    al_v: alV,
    tvmaze_r: tvmazeR,
    rt_critic: rtCritic,
    rt_audience: rtAudience,
    metacritic,
    score: scored.score,
    score_conf: scored.scoreConf,
    source_count: scored.sourceCount,
    pop: scored.pop,
    gem_score: gemScore,
    status,
    seasons,
    episodes,
    total_runtime: totalRuntime,
    ep_avg: epAvg,
    ep_consistency: epConsistency,
    ep_trend: epTrend,
    collection_id: (isDaily && prevRow && prevRow.collection_id)
      ? prevRow.collection_id
      : (tmdb.collection ? tmdb.collection.id : null),
    net: tmdb.net || (tvmaze && tvmaze.network) || null,
    net_id: tmdb.netId || null,
    tags_text: tagsText,
    creators_json: JSON.stringify(tmdb.creators || []),
    tags: dbTags,
    people: (tmdb.people || []).slice().sort((a, b) => (a.personId < b.personId ? -1 : a.personId > b.personId ? 1 : a.role < b.role ? -1 : 1)),
    relations: initialRelations,
    meta_hash: "",
    score_hash: "",
    updated_at: nowMs,
  };

  return { rec, collection: tmdb.collection };
}

/**
 * Pre-deploy validation gate: refuses to emit/deploy a broken catalog snapshot.
 */
export function validateCatalogDb(db, { minValidTitles = 1 } = {}) {
  const count = db.prepare("SELECT COUNT(*) AS c FROM titles").get().c;
  if (count < minValidTitles) {
    throw new Error(`Validation failed: title count ${count} < minValidTitles ${minValidTitles}`);
  }

  const badScores = db.prepare(
    "SELECT COUNT(*) AS c FROM titles WHERE score < 0 OR score > 1000 OR score_conf < 0 OR score_conf > 1000 OR gem_score < 0 OR gem_score > 1000 OR pop < 0 OR pop > 1000"
  ).get().c;
  if (badScores > 0) throw new Error(`Validation failed: ${badScores} rows have out-of-range scores`);

  const badMasks = db.prepare(
    "SELECT COUNT(*) AS c FROM titles WHERE genre_mask < 0 OR genre_mask >= 2147483648 OR subgenre_lo < 0 OR subgenre_lo >= 2147483648 OR subgenre_hi < 0 OR subgenre_hi >= 2147483648"
  ).get().c;
  if (badMasks > 0) throw new Error(`Validation failed: ${badMasks} rows have invalid 31-bit bitmasks`);

  const badKids = db.prepare(
    "SELECT COUNT(*) AS c FROM titles WHERE kids_safe = 1 AND (is_adult = 1 OR kids_blocked = 1 OR (age_rating IS NOT NULL AND age_rating > 12) OR (age_rating IS NULL AND unrated_kids_safe = 0))"
  ).get().c;
  if (badKids > 0) throw new Error(`Validation failed: ${badKids} rows violate fail-closed kids_safe invariant`);

  db.exec("INSERT INTO titles_fts(titles_fts) VALUES('integrity-check');");

  return { titleCount: count, ok: true };
}
