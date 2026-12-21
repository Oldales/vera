// Streaming IMDb TSV.gz ingester (ratings-first 2-pass architecture, tiny RAM footprint).
// Reads official `datasets.imdbws.com` gzipped TSVs (or local `.tsv.gz` files for tests):
//   1. `title.ratings.tsv.gz`  -> builds candidate vote map (`votes >= tvMinVotes` or force-included)
//   2. `title.basics.tsv.gz`   -> keeps only candidate movie/tvSeries/tvMiniSeries rows
//   3. `title.episode.tsv.gz`  -> keeps only episodes belonging to kept TV parents
//   4. `title.ratings.tsv.gz`  -> attaches ratings to kept episodes & computes per-series quality curves

import { createReadStream } from "node:fs";
import { Readable } from "node:stream";
import { createGunzip } from "node:zlib";
import readline from "node:readline";

export const IMDB_URLS = Object.freeze({
  ratings: "https://datasets.imdbws.com/title.ratings.tsv.gz",
  basics: "https://datasets.imdbws.com/title.basics.tsv.gz",
  episode: "https://datasets.imdbws.com/title.episode.tsv.gz",
});

async function openGzipLineStream(source) {
  let rawStream;
  if (/^https?:\/\//i.test(source)) {
    const res = await fetch(source, { headers: { "User-Agent": "VeraCatalogBuilder/1.0" } });
    if (!res.ok || !res.body) throw new Error(`IMDb fetch failed (${res.status}): ${source}`);
    rawStream = Readable.fromWeb(res.body);
  } else {
    rawStream = createReadStream(source);
  }
  const gunzip = createGunzip();
  rawStream.pipe(gunzip);
  return readline.createInterface({ input: gunzip, crlfDelay: Infinity });
}

const VALID_TYPES = new Set(["movie", "tvMovie", "tvSeries", "tvMiniSeries"]);

/**
 * Aggregates rated episodes of a TV series into:
 *   - `epAvg` (×100, vote-weighted)
 *   - `epConsistency` (0..1000, higher = lower episode-to-episode variance; requires >= 4 rated eps)
 *   - `epTrend` (signed integer: (lastThirdAvg - firstThirdAvg) * 100; requires >= 6 rated eps across >= 2 seasons)
 *   - `curve`: `{ seasons: [{ s, avg, count, eps: [[e, r, v], ...] }] }` (capped cleanly for R2 shard sizes)
 */
export function aggregateEpisodeStats(episodes, { maxEpisodesInCurve = 250 } = {}) {
  const rated = [];
  const bySeason = new Map();
  let totalEpisodes = 0;

  for (const ep of episodes) {
    totalEpisodes++;
    const s = Number.isInteger(ep.season) && ep.season > 0 ? ep.season : 0;
    if (s > 0) {
      if (!bySeason.has(s)) bySeason.set(s, []);
      bySeason.get(s).push(ep);
    }
    if (ep.rating > 0 && ep.votes > 0) rated.push(ep);
  }

  if (!rated.length) {
    return {
      seasons: bySeason.size || null,
      episodes: totalEpisodes || null,
      epAvg: null,
      epConsistency: null,
      epTrend: null,
      curve: null,
    };
  }

  // Sort chronologically by (season, episode)
  rated.sort((a, b) => (a.season - b.season) || (a.episode - b.episode));

  let wSum = 0;
  let wDenom = 0;
  for (const ep of rated) {
    // Dampen huge pilot/finale vote spikes with sqrt(votes) so 1 viral episode doesn't dominate
    const w = Math.max(1, Math.sqrt(ep.votes));
    wSum += ep.rating * w;
    wDenom += w;
  }
  const mean = wDenom > 0 ? wSum / wDenom : 0;
  const epAvg = Math.round(mean * 100);

  let epConsistency = null;
  if (rated.length >= 4) {
    let varSum = 0;
    for (const ep of rated) {
      const d = ep.rating - mean;
      varSum += d * d;
    }
    const stdev = Math.sqrt(varSum / rated.length);
    // stdev 0.0 -> 1000, stdev 1.5 -> ~580, stdev >= 3.5 -> 0
    epConsistency = Math.max(0, Math.min(1000, Math.round(1000 - stdev * 280)));
  }

  let epTrend = null;
  const ratedSeasons = new Set(rated.map((e) => e.season).filter((s) => s > 0));
  if (rated.length >= 6 && ratedSeasons.size >= 2) {
    const k = Math.max(2, Math.floor(rated.length / 3));
    const firstAvg = rated.slice(0, k).reduce((acc, e) => acc + e.rating, 0) / k;
    const lastAvg = rated.slice(-k).reduce((acc, e) => acc + e.rating, 0) / k;
    epTrend = Math.round((lastAvg - firstAvg) * 100);
  }

  // Build compact per-season curve for R2 (omit individual episode tuples for soap/mega-series > maxEpisodesInCurve)
  const includePerEp = rated.length <= maxEpisodesInCurve;
  const seasonsArr = [...bySeason.entries()]
    .sort(([a], [b]) => a - b)
    .map(([s, list]) => {
      list.sort((a, b) => a.episode - b.episode);
      const sRated = list.filter((e) => e.rating > 0 && e.votes > 0);
      const sAvg = sRated.length
        ? Math.round((sRated.reduce((acc, e) => acc + e.rating, 0) / sRated.length) * 100)
        : null;
      const entry = { s, avg: sAvg, count: list.length };
      if (includePerEp && sRated.length) {
        entry.eps = sRated.map((e) => [e.episode, Math.round(e.rating * 100), e.votes]);
      }
      return entry;
    });

  return {
    seasons: bySeason.size || null,
    episodes: totalEpisodes || null,
    epAvg,
    epConsistency,
    epTrend,
    curve: seasonsArr.length ? { seasons: seasonsArr } : null,
  };
}

/**
 * Loads IMDb candidate titles & TV episode intelligence via 2-pass streaming.
 * @returns {Promise<{ titles: Map<string, object>, episodeCurves: Map<string, object> }>}
 */
export async function loadImdbData({
  ratingsSource = IMDB_URLS.ratings,
  basicsSource = IMDB_URLS.basics,
  episodeSource = IMDB_URLS.episode,
  movieMinVotes = 300,
  tvMinVotes = 200,
  forceIncludeIds = new Set(),
  skipEpisodes = false,
} = {}) {
  const minFloor = Math.min(movieMinVotes, tvMinVotes);

  // Pass 1: title.ratings.tsv.gz -> keep ratings meeting floor or force-included
  const candidateRatings = new Map();
  {
    const rl = await openGzipLineStream(ratingsSource);
    let first = true;
    for await (const line of rl) {
      if (first) { first = false; continue; }
      const t1 = line.indexOf("\t");
      const t2 = line.indexOf("\t", t1 + 1);
      if (t1 <= 0 || t2 <= t1) continue;
      const tconst = line.slice(0, t1);
      const votes = Number(line.slice(t2 + 1));
      if (!Number.isFinite(votes)) continue;
      if (votes < minFloor && !forceIncludeIds.has(tconst)) continue;
      const rating = Number(line.slice(t1 + 1, t2));
      if (!Number.isFinite(rating) || rating <= 0) continue;
      candidateRatings.set(tconst, { r: Math.round(rating * 100), v: Math.floor(votes) });
    }
  }

  // Pass 2: title.basics.tsv.gz -> keep only matching movies/series
  const titles = new Map();
  const tvParents = new Set();
  {
    const rl = await openGzipLineStream(basicsSource);
    let first = true;
    for await (const line of rl) {
      if (first) { first = false; continue; }
      const cols = line.split("\t");
      if (cols.length < 9) continue;
      const tconst = cols[0];
      const forced = forceIncludeIds.has(tconst);
      const rat = candidateRatings.get(tconst);
      if (!rat && !forced) continue;

      const titleType = cols[1];
      if (!VALID_TYPES.has(titleType)) continue;
      const media = (titleType === "movie" || titleType === "tvMovie") ? "movie" : "tv";
      const votes = rat ? rat.v : 0;
      if (!forced) {
        if (media === "movie" && votes < movieMinVotes) continue;
        if (media === "tv" && votes < tvMinVotes) continue;
      }

      const isAdult = cols[4] === "1";
      const startYear = cols[5] !== "\\N" ? Number(cols[5]) : null;
      const endYear = cols[6] !== "\\N" ? Number(cols[6]) : null;
      const runtime = cols[7] !== "\\N" ? Number(cols[7]) : null;
      const genres = cols[8] && cols[8] !== "\\N" ? cols[8].split(",").map((g) => g.trim()).filter(Boolean) : [];

      titles.set(tconst, {
        imdbId: tconst,
        media,
        isMiniseries: titleType === "tvMiniSeries",
        primaryTitle: cols[2] || "",
        originalTitle: cols[3] || "",
        isAdult,
        year: Number.isInteger(startYear) ? startYear : null,
        endYear: Number.isInteger(endYear) ? endYear : null,
        runtime: Number.isInteger(runtime) && runtime > 0 ? runtime : null,
        imdbGenres: genres,
        imdbR: rat ? rat.r : null,
        imdbV: votes,
        epStats: null,
      });
      if (media === "tv") tvParents.add(tconst);
    }
  }

  // Free candidateRatings before episode pass
  candidateRatings.clear();

  const episodeCurves = new Map();
  if (!skipEpisodes && tvParents.size > 0 && episodeSource) {
    // Pass 3: title.episode.tsv.gz -> map episode tconst -> parent entry
    const epByParent = new Map();
    const epLookup = new Map(); // epTconst -> epObj
    {
      const rl = await openGzipLineStream(episodeSource);
      let first = true;
      for await (const line of rl) {
        if (first) { first = false; continue; }
        const cols = line.split("\t");
        if (cols.length < 4) continue;
        const parentId = cols[1];
        if (!tvParents.has(parentId)) continue;
        const epId = cols[0];
        const season = cols[2] !== "\\N" ? Number(cols[2]) : 0;
        const episode = cols[3] !== "\\N" ? Number(cols[3]) : 0;
        const epObj = {
          season: Number.isInteger(season) && season > 0 ? season : 0,
          episode: Number.isInteger(episode) && episode > 0 ? episode : 0,
          rating: 0,
          votes: 0,
        };
        if (!epByParent.has(parentId)) epByParent.set(parentId, []);
        epByParent.get(parentId).push(epObj);
        epLookup.set(epId, epObj);
      }
    }

    // Pass 4: re-stream title.ratings.tsv.gz -> attach ratings to kept episodes only
    if (epLookup.size > 0) {
      const rl = await openGzipLineStream(ratingsSource);
      let first = true;
      for await (const line of rl) {
        if (first) { first = false; continue; }
        const t1 = line.indexOf("\t");
        if (t1 <= 0) continue;
        const epId = line.slice(0, t1);
        const epObj = epLookup.get(epId);
        if (!epObj) continue;
        const t2 = line.indexOf("\t", t1 + 1);
        if (t2 <= t1) continue;
        const rating = Number(line.slice(t1 + 1, t2));
        const votes = Number(line.slice(t2 + 1));
        if (Number.isFinite(rating) && rating > 0 && Number.isFinite(votes) && votes > 0) {
          epObj.rating = rating;
          epObj.votes = Math.floor(votes);
        }
      }
    }
    epLookup.clear();

    for (const [parentId, eps] of epByParent.entries()) {
      const agg = aggregateEpisodeStats(eps);
      const t = titles.get(parentId);
      if (t) {
        t.epStats = {
          seasons: agg.seasons,
          episodes: agg.episodes,
          epAvg: agg.epAvg,
          epConsistency: agg.epConsistency,
          epTrend: agg.epTrend,
        };
      }
      if (agg.curve) episodeCurves.set(parentId, agg.curve);
    }
  }

  return { titles, episodeCurves };
}
