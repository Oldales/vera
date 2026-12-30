// Canonical franchise graph builder across TVDB, TMDB, curated overrides, AniList, and Wikidata.

import { titleId, titlePk } from "../../catalog-shared/taxonomy.mjs";
import { computeKidsMeta } from "../../catalog-shared/scoring.mjs";
import { normalizeTmdbDetail } from "./tmdb.mjs";
import {
  ANILIST_MAX_ENTITIES,
  ANIME_COLLECTION_RELS,
  IMDB_RE,
  MAX_CANONICAL_ITEMS,
  STUB_TMDB_TTL_MS,
  TVDB_LIST_MAX_ENTITIES,
  WIKIDATA_MAX_ENTITIES,
  WIKIDATA_UNIVERSE_RE,
  collectionBaseName,
  isTvdbEditorialList,
  normalizeReleaseDate,
  parseDateNum,
  preferMorePreciseDate,
} from "./tvdb-client.mjs";

export function compareRosterItems(a, b) {
  const da = parseDateNum(a && a.releaseDate);
  const db = parseDateNum(b && b.releaseDate);
  if (da != null && db != null) {
    if (da !== db) return da - db;
  } else if (da != null) {
    return -1;
  } else if (db != null) {
    return 1;
  }
  const ia = String((a && (a.imdbId || a.id)) || "");
  const ib = String((b && (b.imdbId || b.id)) || "");
  return ia < ib ? -1 : ia > ib ? 1 : 0;
}

function compareRecords(a, b) {
  return compareRosterItems(
    { releaseDate: a.release_date, imdbId: a.imdb_id, id: a.id },
    { releaseDate: b.release_date, imdbId: b.imdb_id, id: b.id },
  ) || (a.pk - b.pk);
}

function franchiseBaseMatches(aName, bName) {
  const a = collectionBaseName(aName);
  const b = collectionBaseName(bName);
  if (!a || !b) return false;
  if (a === b) return true;
  const isPrefix = (p, f) => p.length >= 6 && p.includes(" ") && f.startsWith(`${p} `);
  return isPrefix(a, b) || isPrefix(b, a);
}

/**
 * Hydrates a 0-vote / upcoming franchise member not in D1 into a slim R2 stub with TMDB artwork/dates
 * and fail-closed `computeKidsMeta` audience flags. Drops adult stubs (`null`).
 */
export async function hydrateStubFromTmdb(entry, { tmdbClient = null, tmdbCache = null, nowMs = Date.now() } = {}) {
  const imdbId = entry.imdbId;
  const preferredMedia = entry.media === "movie" ? "movie" : "tv";
  let norm = null;
  let staleNorm = null;
  let knownMedia = entry.tmdbId > 0 ? preferredMedia : null;
  let knownTmdbId = entry.tmdbId > 0 ? Number(entry.tmdbId) : 0;

  if (!knownTmdbId && tmdbCache) {
    const mapped = tmdbCache.getImdbMap(imdbId);
    if (mapped && !mapped.not_found && mapped.tmdb_id && mapped.media) {
      knownMedia = mapped.media;
      knownTmdbId = Number(mapped.tmdb_id);
    }
  }

  if (knownMedia && knownTmdbId > 0 && tmdbCache) {
    const det = tmdbCache.getDetail(knownMedia, knownTmdbId);
    if (det && det.payload) {
      const parsed = normalizeTmdbDetail(knownMedia, det.payload);
      if (!tmdbClient || (nowMs - Number(det.fetchedAt || 0) < STUB_TMDB_TTL_MS)) {
        norm = parsed;
      } else {
        staleNorm = parsed;
      }
    }
  }

  if (!norm && tmdbClient) {
    try {
      if (!knownTmdbId) {
        const found = await tmdbClient.findByImdb(imdbId, preferredMedia);
        if (found && found.tmdbId) {
          knownMedia = found.media;
          knownTmdbId = Number(found.tmdbId);
          if (tmdbCache) tmdbCache.putImdbMap(imdbId, knownMedia, knownTmdbId, 0, nowMs);
          const det = tmdbCache ? tmdbCache.getDetail(knownMedia, knownTmdbId) : null;
          if (det && det.payload && (nowMs - Number(det.fetchedAt || 0) < STUB_TMDB_TTL_MS)) {
            norm = normalizeTmdbDetail(knownMedia, det.payload);
          } else if (det && det.payload) {
            staleNorm = normalizeTmdbDetail(knownMedia, det.payload);
          }
        }
        // Never write `not_found = 1` to shared `imdb_map` (upcoming titles must not be permanently suppressed).
      }
      if (!norm && knownMedia && knownTmdbId > 0) {
        const payload = await tmdbClient.fetchDetail(knownMedia, knownTmdbId);
        if (payload) {
          if (tmdbCache) tmdbCache.putDetail(knownMedia, knownTmdbId, imdbId, payload, nowMs);
          norm = normalizeTmdbDetail(knownMedia, payload);
        }
      }
    } catch {
      norm = null;
    }
  }

  if (!norm && staleNorm) norm = staleNorm;

  if (norm) {
    if (norm.isAdult || norm.adult) return null;
    const kids = computeKidsMeta({
      media: norm.media,
      isAdult: !!(norm.isAdult || norm.adult),
      genreIds: norm.genreIds || [],
      ageRating: norm.ageRating ?? null,
      anilistBlocked: false,
    });
    const releaseDate = preferMorePreciseDate(norm.releaseDate, entry.releaseDate);
    const year = releaseDate ? Number(releaseDate.slice(0, 4)) || null : (norm.year || null);
    return {
      id: imdbId,
      catalogId: titleId(norm.media, norm.tmdbId),
      pk: titlePk(norm.media, norm.tmdbId),
      media: norm.media,
      tmdbId: norm.tmdbId,
      imdbId,
      title: norm.title || entry.name || imdbId,
      year,
      releaseDate,
      posterPath: norm.posterPath || null,
      posterUrl: norm.posterPath ? null : (entry.posterUrl || null),
      kidsSafe: kids.kidsSafe ? 1 : 0,
      kidsBlocked: kids.kidsBlocked ? 1 : 0,
      unratedKidsSafe: kids.unratedKidsSafe ? 1 : 0,
      ageRating: kids.ageRating ?? null,
      isAdult: 0,
      stub: true,
    };
  }

  const releaseDate = normalizeReleaseDate(entry.releaseDate);
  const year = releaseDate ? Number(releaseDate.slice(0, 4)) || null : null;
  return {
    id: imdbId,
    catalogId: null,
    pk: 0,
    media: preferredMedia,
    tmdbId: null,
    imdbId,
    title: entry.name || imdbId,
    year,
    releaseDate,
    posterPath: null,
    posterUrl: entry.posterUrl || null,
    kidsSafe: 0,
    kidsBlocked: 1,
    unratedKidsSafe: 0,
    ageRating: null,
    stub: true,
  };
}

/**
 * Builds the canonical D1/R2 franchise map across TVDB, TMDB, overrides, AniList, and Wikidata.
 * Updates `rec.collection_id` and `collection` relations in `recordsByPk`, and returns R2 blob maps + stats, plus
 * `unresolvedIds`: catalog ids with an AniList collection relation that found no title or made no franchise.
 */
export async function buildCanonicalFranchises({
  recordsByPk,
  recordsByImdb,
  tmdbCollections = new Map(),
  tvdbFranchises = [],
  pendingAnimeRelations = [],
  wikidataFranchises = [],
  overrides = { supplements: [], franchises: [] },
  tmdbClient = null,
  tmdbCache = null,
  stubConcurrency = 6,
  nowMs = Date.now(),
} = {}) {
  const franchises = new Map();

  function ensureFranchise(cid, { name, source, priority, listId = 0 }) {
    if (!franchises.has(cid)) {
      franchises.set(cid, {
        id: cid,
        name: String(name || "").trim(),
        source,
        priority,
        listId,
        members: new Map(),
      });
    }
    return franchises.get(cid);
  }

  function addMember(fr, m) {
    if (!m || !IMDB_RE.test(String(m.imdbId || ""))) return;
    const imdbId = String(m.imdbId);
    const rec = m.rec || recordsByImdb.get(imdbId) || null;
    const prev = fr.members.get(imdbId);
    const media = (rec && rec.media) || (m.media === "movie" ? "movie" : (m.media === "tv" ? "tv" : (prev && prev.media) || "tv"));
    const mergedDate = preferMorePreciseDate(
      (rec && rec.release_date) || (prev && prev.releaseDate) || null,
      m.releaseDate || null,
    );
    fr.members.set(imdbId, {
      media,
      tmdbId: (rec && rec.tmdb_id) || Number(m.tmdbId) || (prev && prev.tmdbId) || null,
      imdbId,
      name: (rec && rec.title) || m.name || (prev && prev.name) || "",
      releaseDate: mergedDate,
      posterUrl: m.posterUrl || (prev && prev.posterUrl) || null,
      rec: rec || (prev && prev.rec) || null,
    });
  }

  // 1. Register official TVDB franchises and freeze pre-alignment sizes.
  const tvdbByImdb = new Map();
  for (const tf of tvdbFranchises || []) {
    if (!tf || !tf.collectionId || !tf.name || !Array.isArray(tf.entities) || tf.entities.length < 2) continue;
    const fr = ensureFranchise(tf.collectionId, {
      name: tf.name,
      source: "tvdb",
      priority: 1,
      listId: Number(tf.listId) || 0,
    });
    for (const e of tf.entities) {
      addMember(fr, e);
      if (e && IMDB_RE.test(String(e.imdbId || ""))) {
        const list = tvdbByImdb.get(e.imdbId) || [];
        if (!list.includes(fr)) list.push(fr);
        tvdbByImdb.set(e.imdbId, list);
      }
    }
  }
  for (const fr of franchises.values()) {
    if (fr.source === "tvdb") fr.baseSize = fr.members.size;
  }

  // 1:1 with `pickTightestTvdbList` (`CollectionSpec.lean`).
  function pickTightestTvdbForImdb(imdbId) {
    const cands = tvdbByImdb.get(imdbId);
    if (!cands || !cands.length) return null;
    let best = null;
    for (const c of cands) {
      const cnt = c.baseSize ?? c.members.size;
      if (cnt < 2 || cnt > TVDB_LIST_MAX_ENTITIES) continue;
      const bestCnt = best ? (best.baseSize ?? best.members.size) : Infinity;
      if (!best || cnt < bestCnt || (cnt === bestCnt && c.listId < best.listId)) {
        best = c;
      }
    }
    return best;
  }

  // 2. Align TMDB movie collections with official TVDB franchises (`mergeMovieCollections`).
  const tmdbToCanonicalCid = new Map();
  const tmdbColByImdb = new Map();
  const tmdbBoundFranchise = new Map();
  const sortedTmdbCols = [...tmdbCollections.entries()].sort(([a], [b]) => (String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0));
  for (const [rawCid, col] of sortedTmdbCols) {
    const cid = String(rawCid);
    const items = Array.isArray(col.items) ? col.items : [];
    const extraParts = Array.isArray(col.extraParts) ? col.extraParts : [];
    const tmdbImdbs = new Set();
    for (const r of items) if (r && r.imdb_id && IMDB_RE.test(r.imdb_id)) tmdbImdbs.add(r.imdb_id);
    for (const p of extraParts) if (p && IMDB_RE.test(p.imdbId || "")) tmdbImdbs.add(p.imdbId);
    if (tmdbImdbs.size < 2) continue;
    for (const imdb of tmdbImdbs) tmdbColByImdb.set(imdb, cid);

    const candidateTvdb = new Map();
    for (const imdb of tmdbImdbs) {
      for (const tf of tvdbByImdb.get(imdb) || []) candidateTvdb.set(tf.id, tf);
    }
    const tmdbBase = collectionBaseName(col.name);
    let alignedTvdb = null;
    for (const tf of candidateTvdb.values()) {
      let overlap = 0;
      for (const imdb of tmdbImdbs) {
        if (tf.members.has(imdb)) overlap++;
      }
      const tvdbBase = collectionBaseName(tf.name);
      const nameMatches = !!(tmdbBase && tmdbBase === tvdbBase);
      const tfSize = tf.baseSize ?? tf.members.size;
      const addedCount = tmdbImdbs.size - overlap;
      if ((overlap >= 2 || (overlap >= 1 && nameMatches)) && tf.members.size + addedCount <= MAX_CANONICAL_ITEMS) {
        const bestSize = alignedTvdb ? (alignedTvdb.baseSize ?? alignedTvdb.members.size) : Infinity;
        if (!alignedTvdb || tfSize < bestSize || (tfSize === bestSize && tf.listId < alignedTvdb.listId)) {
          alignedTvdb = tf;
        }
      }
    }

    const targetFr = alignedTvdb || ensureFranchise(cid, { name: col.name, source: "tmdb", priority: 2 });
    for (const r of items) {
      if (r && r.imdb_id) addMember(targetFr, { media: r.media, imdbId: r.imdb_id, name: r.title, releaseDate: r.release_date, rec: r });
    }
    for (const p of extraParts) addMember(targetFr, p);
    for (const imdb of tmdbImdbs) tmdbBoundFranchise.set(imdb, targetFr.id);
    tmdbToCanonicalCid.set(cid, targetFr.id);
  }

  // 3. Apply curated standalone overrides and pinned supplements.
  for (const ov of (overrides && overrides.franchises) || []) {
    if (!ov || !ov.id || !ov.name || !Array.isArray(ov.items) || ov.items.length < 2) continue;
    const fr = ensureFranchise(String(ov.id), { name: ov.name, source: "override", priority: 0 });
    for (const it of ov.items) {
      if (it && IMDB_RE.test(String(it.imdbId || ""))) {
        addMember(fr, { media: it.media || "tv", imdbId: String(it.imdbId), name: it.name || "", releaseDate: it.releaseDate || null });
      }
    }
  }

  const pinnedByImdb = new Map();
  const deferredSupplements = [];
  for (const sup of (overrides && overrides.supplements) || []) {
    if (!sup || !IMDB_RE.test(String(sup.matchImdb || "")) || !Array.isArray(sup.addImdbs) || !sup.addImdbs.length) continue;
    const matchImdb = String(sup.matchImdb);
    let targetFr = pickTightestTvdbForImdb(matchImdb);
    if (!targetFr) {
      for (const fr of franchises.values()) {
        if (fr.members.has(matchImdb)) { targetFr = fr; break; }
      }
    }
    if (!targetFr && sup.fallbackName) {
      const slug = String(sup.slug || matchImdb).replace(/[^a-z0-9_-]/gi, "");
      targetFr = ensureFranchise(`vera:${slug}`, { name: sup.fallbackName, source: "override", priority: 0 });
      const mRec = recordsByImdb.get(matchImdb) || null;
      addMember(targetFr, {
        media: (mRec && mRec.media) || "tv",
        imdbId: matchImdb,
        name: (mRec && mRec.title) || "",
        releaseDate: (mRec && mRec.release_date) || null,
        rec: mRec,
      });
    }
    if (targetFr) {
      pinnedByImdb.set(matchImdb, targetFr.id);
      for (const it of sup.addImdbs) {
        if (it && IMDB_RE.test(String(it.imdbId || ""))) {
          const addedId = String(it.imdbId);
          addMember(targetFr, { media: it.media || "tv", imdbId: addedId, name: it.name || "", releaseDate: it.releaseDate || null });
          pinnedByImdb.set(addedId, targetFr.id);
        }
      }
    } else {
      deferredSupplements.push(sup);
    }
  }

  // 4. Hydrate stubs BEFORE canonical assignment so dropped adult-stub lists never strand titles (`CollectionSpec.lean` Theorem 30).
  const stubCache = new Map();
  const stubsToHydrate = new Map();
  const candidateFranchises = [...franchises.values()].filter(
    (fr) => fr.members.size >= 2 && [...fr.members.values()].some((m) => !!m.rec),
  );
  for (const fr of candidateFranchises) {
    for (const [imdbId, m] of fr.members.entries()) {
      if (!m.rec && !stubsToHydrate.has(imdbId)) stubsToHydrate.set(imdbId, m);
    }
  }

  const stubQueue = [...stubsToHydrate.entries()];
  let stubCursor = 0;
  const sWorkers = Math.min(stubConcurrency, Math.max(1, stubQueue.length));
  await Promise.all(Array.from({ length: sWorkers }, async () => {
    while (true) {
      const idx = stubCursor++;
      if (idx >= stubQueue.length) break;
      const [imdbId, m] = stubQueue[idx];
      stubCache.set(imdbId, await hydrateStubFromTmdb(m, { tmdbClient, tmdbCache, nowMs }));
    }
  }));

  function buildSurvivingEntries(fr) {
    const entries = [];
    const d1Members = [];
    let stubCount = 0;
    for (const [imdbId, m] of fr.members.entries()) {
      const tmdbCol = tmdbColByImdb.get(imdbId) || null;
      if (m.rec) {
        d1Members.push(m.rec);
        entries.push({
          imdbId,
          item: {
            id: m.rec.imdb_id || m.rec.id,
            catalogId: m.rec.id,
            pk: m.rec.pk,
            media: m.rec.media,
            tmdbId: m.rec.tmdb_id,
            imdbId: m.rec.imdb_id,
            title: m.rec.title,
            year: m.rec.year,
            releaseDate: m.rec.release_date || null,
            posterPath: m.rec.poster_path || null,
            ...(tmdbCol ? { tmdbCol } : {}),
            kidsSafe: m.rec.kids_safe ? 1 : 0,
            kidsBlocked: m.rec.kids_blocked === undefined ? 1 : (m.rec.kids_blocked ? 1 : 0),
            unratedKidsSafe: m.rec.unrated_kids_safe ? 1 : 0,
            ageRating: m.rec.age_rating ?? null,
            isAdult: m.rec.is_adult ? 1 : 0,
            stub: false,
          },
        });
      } else {
        const stub = stubCache.get(imdbId);
        if (stub) {
          stubCount++;
          entries.push({ imdbId, item: tmdbCol ? { ...stub, tmdbCol } : stub });
        }
      }
    }
    if (entries.length < 2) return null;
    entries.sort((a, b) => compareRosterItems(a.item, b.item));
    return { fr, entries, d1Members, stubCount };
  }

  const survivingPreAnime = [];
  for (const fr of candidateFranchises) {
    const built = buildSurvivingEntries(fr);
    if (built) survivingPreAnime.push(built);
  }
  const survivingById = new Map(survivingPreAnime.map((s) => [s.fr.id, s]));

  // 5. Assign canonical `collectionId` over surviving franchises (override > tightest TVDB > TMDB).
  const canonicalByTitle = new Map();
  const orderedSurviving = survivingPreAnime.slice().sort((a, b) => {
    if (a.fr.priority !== b.fr.priority) return a.fr.priority - b.fr.priority;
    const sa = a.fr.baseSize ?? a.entries.length;
    const sb = b.fr.baseSize ?? b.entries.length;
    if (sa !== sb) return sa - sb;
    if (a.entries.length !== b.entries.length) return a.entries.length - b.entries.length;
    return a.fr.id < b.fr.id ? -1 : a.fr.id > b.fr.id ? 1 : 0;
  });
  for (const { fr, entries } of orderedSurviving) {
    for (const { imdbId } of entries) {
      const pinned = pinnedByImdb.get(imdbId);
      if (fr.source !== "override" && pinned && pinned !== fr.id && survivingById.has(pinned)) continue;
      if (fr.source === "tvdb" && pinned !== fr.id) {
        const bound = tmdbBoundFranchise.get(imdbId);
        if (bound && bound !== fr.id && survivingById.has(bound)) continue;
      }
      if (!canonicalByTitle.has(imdbId)) canonicalByTitle.set(imdbId, fr);
    }
  }

  // 6. Unified AniList connected-component graph with guarded standalone `tmdb_col:*` absorption.
  const absorbedStandaloneCids = new Set();
  const standaloneTmdbByCid = new Map();
  const standaloneTmdbCidByImdb = new Map();
  const partiallyLockedTmdbImdbs = new Set();
  for (const s of survivingPreAnime) {
    if (s.fr.source !== "tmdb") continue;
    const anyLocked = s.entries.some(({ imdbId }) => {
      const assigned = canonicalByTitle.get(imdbId);
      return assigned && assigned.id !== s.fr.id;
    });
    if (anyLocked) {
      for (const { imdbId } of s.entries) partiallyLockedTmdbImdbs.add(imdbId);
      continue;
    }
    standaloneTmdbByCid.set(s.fr.id, s);
    for (const { imdbId } of s.entries) standaloneTmdbCidByImdb.set(imdbId, s.fr.id);
  }

  const lockedByHigher = (imdbId) => {
    if (partiallyLockedTmdbImdbs.has(imdbId)) return true;
    const cur = canonicalByTitle.get(imdbId);
    return !!(cur && (cur.source === "override" || cur.source === "tvdb"));
  };

  const animeAdj = new Map();
  const addEdge = (a, b) => {
    if (a === b) return;
    if (!animeAdj.has(a)) animeAdj.set(a, new Set());
    if (!animeAdj.has(b)) animeAdj.set(b, new Set());
    animeAdj.get(a).add(b);
    animeAdj.get(b).add(a);
  };
  const unresolvedIds = new Set();
  const animeRelatedRecs = new Set();
  for (const entry of pendingAnimeRelations || []) {
    const fromRec = recordsByPk.get(entry.fromPk);
    if (!fromRec) continue;
    const canLink = !!fromRec.imdb_id && IMDB_RE.test(fromRec.imdb_id) && !lockedByHigher(fromRec.imdb_id);
    const relList = Array.isArray(entry.franchiseRelations) ? entry.franchiseRelations : (entry.relations || []);
    for (const rel of relList) {
      if (!ANIME_COLLECTION_RELS.has(rel.rel)) continue;
      let target = null;
      if (rel.targetTmdbId) target = recordsByPk.get(titlePk(rel.targetMedia, rel.targetTmdbId));
      if (!target && rel.targetImdbId) target = recordsByImdb.get(rel.targetImdbId);
      if (!target || !target.imdb_id || !IMDB_RE.test(target.imdb_id)) {
        unresolvedIds.add(fromRec.id);
        continue;
      }
      if (target.pk !== fromRec.pk) {
        animeRelatedRecs.add(fromRec);
        animeRelatedRecs.add(target);
      }
      if (!canLink || lockedByHigher(target.imdb_id)) continue;
      addEdge(fromRec.pk, target.pk);
    }
    const parentList = Array.isArray(entry.parentRelations) ? entry.parentRelations : [];
    for (const rel of parentList) {
      let target = null;
      if (rel.targetTmdbId) target = recordsByPk.get(titlePk(rel.targetMedia, rel.targetTmdbId));
      if (!target && rel.targetImdbId) target = recordsByImdb.get(rel.targetImdbId);
      if (!target || !target.imdb_id || !IMDB_RE.test(target.imdb_id)) {
        unresolvedIds.add(fromRec.id);
        continue;
      }
      if (target.pk !== fromRec.pk) animeRelatedRecs.add(fromRec);
    }
  }

  const surviving = survivingPreAnime.slice();
  const rawAnimeComps = [];
  const visitedAnime = new Set();
  for (const startPk of animeAdj.keys()) {
    if (visitedAnime.has(startPk)) continue;
    const comp = [];
    const queue = [startPk];
    visitedAnime.add(startPk);
    while (queue.length) {
      const cur = queue.shift();
      const r = recordsByPk.get(cur);
      if (r) comp.push(r);
      for (const nxt of animeAdj.get(cur) || []) {
        if (!visitedAnime.has(nxt)) {
          visitedAnime.add(nxt);
          queue.push(nxt);
        }
      }
    }
    if (comp.length >= 2) {
      comp.sort(compareRecords);
      rawAnimeComps.push(comp);
    }
  }

  const claimedTmdbByAnime = new Set();
  for (const rawComp of rawAnimeComps) {
    const anchorTitle = String((rawComp[0] && rawComp[0].title) || "").split(":")[0].trim() || String((rawComp[0] && rawComp[0].title) || "");
    const touchedTmdbCounts = new Map();
    for (const r of rawComp) {
      const tcid = standaloneTmdbCidByImdb.get(r.imdb_id);
      if (tcid) touchedTmdbCounts.set(tcid, (touchedTmdbCounts.get(tcid) || 0) + 1);
    }
    const alignedTmdbCids = [];
    const unalignedTmdbCids = new Set();
    for (const [tcid, overlap] of [...touchedTmdbCounts.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
      const s = standaloneTmdbByCid.get(tcid);
      if (!s || claimedTmdbByAnime.has(tcid)) { unalignedTmdbCids.add(tcid); continue; }
      const nameMatches = franchiseBaseMatches(s.fr.name, anchorTitle);
      if (overlap >= 2 || (overlap >= 1 && nameMatches)) {
        alignedTmdbCids.push(tcid);
      } else {
        unalignedTmdbCids.add(tcid);
      }
    }

    const compByImdb = new Map();
    let hasNonTmdb = false;
    for (const r of rawComp) {
      const tcid = standaloneTmdbCidByImdb.get(r.imdb_id);
      if (tcid && unalignedTmdbCids.has(tcid)) continue;
      if (!tcid) hasNonTmdb = true;
      compByImdb.set(r.imdb_id, r);
    }
    for (const tcid of alignedTmdbCids) {
      const s = standaloneTmdbByCid.get(tcid);
      if (!s) continue;
      for (const r of s.d1Members) {
        if (r && r.imdb_id && !lockedByHigher(r.imdb_id)) compByImdb.set(r.imdb_id, r);
      }
    }
    let comp = [...compByImdb.values()];
    if (comp.length < 2) continue;
    if (!hasNonTmdb && alignedTmdbCids.length === 1) {
      const only = standaloneTmdbByCid.get(alignedTmdbCids[0]);
      if (only && comp.length <= only.d1Members.length) continue;
    }

    comp.sort(compareRecords);
    const anchor = comp[0];
    if (comp.length > ANILIST_MAX_ENTITIES) {
      const rest = comp.slice(1).sort((a, b) =>
        (Number(b.pop) || 0) - (Number(a.pop) || 0)
        || (Number(b.score) || 0) - (Number(a.score) || 0)
        || compareRecords(a, b),
      );
      comp = [anchor, ...rest.slice(0, ANILIST_MAX_ENTITIES - 1)];
      comp.sort(compareRecords);
    }
    const keptImdbs = new Set(comp.map((r) => r.imdb_id));
    const baseTitle = String(anchor.title || "").split(":")[0].trim() || anchor.title;
    const cid = `ani:${anchor.imdb_id}`;
    const fr = ensureFranchise(cid, { name: `${baseTitle} Collection`, source: "anilist", priority: 3 });
    for (const r of comp) {
      addMember(fr, { media: r.media, imdbId: r.imdb_id, name: r.title, releaseDate: r.release_date, rec: r });
    }
    // Absorb a standalone `tmdb_col:*` only when all D1 members and 0-vote stubs fit within ANILIST_MAX_ENTITIES.
    const absorbedHere = [];
    for (const tcid of alignedTmdbCids) {
      const s = standaloneTmdbByCid.get(tcid);
      if (!s) continue;
      if (!s.d1Members.every((r) => keptImdbs.has(r.imdb_id))) continue;
      const stubsToAdd = s.entries.filter(({ imdbId, item }) => item.stub && !fr.members.has(imdbId));
      if (fr.members.size + stubsToAdd.length > ANILIST_MAX_ENTITIES) continue;
      for (const { imdbId, item } of stubsToAdd) {
        addMember(fr, { media: item.media, imdbId, name: item.title, releaseDate: item.releaseDate, posterUrl: item.posterUrl || null });
      }
      absorbedHere.push(tcid);
    }
    const built = buildSurvivingEntries(fr);
    if (!built) continue;
    surviving.push(built);
    for (const { imdbId } of built.entries) canonicalByTitle.set(imdbId, fr);
    for (const tcid of absorbedHere) {
      claimedTmdbByAnime.add(tcid);
      absorbedStandaloneCids.add(tcid);
      tmdbToCanonicalCid.set(tcid, cid);
    }
  }

  // 6c. Wikidata `P8345` bridge with zero-leftover guard (`CollectionSpec.lean` Theorem 31).
  const wdRawList = wikidataFranchises instanceof Map
    ? [...wikidataFranchises.values()]
    : (Array.isArray(wikidataFranchises) ? wikidataFranchises : []);
  const wdCandidates = [];
  for (const wf of wdRawList) {
    if (!wf) continue;
    const qid = String(wf.qid || wf.id || "").trim();
    const name = String(wf.name || "").trim();
    if (!/^Q\d+$/.test(qid) || !name || /^Q\d+$/.test(name) || isTvdbEditorialList({ name }) || WIKIDATA_UNIVERSE_RE.test(name)) continue;
    const rawImdbs = wf.imdbIds instanceof Set ? [...wf.imdbIds] : (Array.isArray(wf.imdbIds) ? wf.imdbIds : []);
    const catalogRecs = [];
    const seenImdb = new Set();
    for (const id of rawImdbs) {
      const clean = String(id || "").trim();
      if (!IMDB_RE.test(clean) || seenImdb.has(clean)) continue;
      const rec = recordsByImdb.get(clean);
      if (rec) {
        seenImdb.add(clean);
        catalogRecs.push(rec);
      }
    }
    if (catalogRecs.length < 2 || catalogRecs.length > WIKIDATA_MAX_ENTITIES) continue;
    wdCandidates.push({ qid, name, catalogRecs, imdbSet: seenImdb });
  }
  wdCandidates.sort((a, b) => (a.catalogRecs.length - b.catalogRecs.length) || (a.qid < b.qid ? -1 : a.qid > b.qid ? 1 : 0));

  const lockedBeforeWikidata = (imdbId) => {
    if (partiallyLockedTmdbImdbs.has(imdbId)) return true;
    const cur = canonicalByTitle.get(imdbId);
    return !!(cur && cur.source !== "tmdb");
  };
  let wikidataFranchiseCount = 0;
  for (const wf of wdCandidates) {
    if (wf.catalogRecs.some((rec) => lockedBeforeWikidata(rec.imdb_id))) continue;

    const wdBase = collectionBaseName(wf.name);
    const candidateTmdbCids = new Set();
    for (const rec of wf.catalogRecs) {
      const tcid = standaloneTmdbCidByImdb.get(rec.imdb_id);
      if (tcid && !absorbedStandaloneCids.has(tcid)) candidateTmdbCids.add(tcid);
    }
    const alignedTmdbCids = [];
    const unalignedTmdbCids = new Set();
    for (const tcid of [...candidateTmdbCids].sort()) {
      const s = standaloneTmdbByCid.get(tcid);
      if (!s) continue;
      if (s.entries.some(({ imdbId }) => lockedBeforeWikidata(imdbId))) { unalignedTmdbCids.add(tcid); continue; }
      let overlap = 0;
      for (const { imdbId } of s.entries) {
        if (wf.imdbSet.has(imdbId)) overlap++;
      }
      const tmdbBase = collectionBaseName(s.fr.name);
      const nameMatches = !!(wdBase && tmdbBase && wdBase === tmdbBase);
      if (overlap >= 2 || (overlap >= 1 && nameMatches)) {
        alignedTmdbCids.push(tcid);
      } else {
        unalignedTmdbCids.add(tcid);
      }
    }

    const memberRecs = new Map();
    const extraStubs = new Map();
    let hasNonTmdb = false;
    let keptFromCatalog = 0;
    for (const rec of wf.catalogRecs) {
      const tcid = standaloneTmdbCidByImdb.get(rec.imdb_id);
      if (tcid && unalignedTmdbCids.has(tcid)) continue;
      if (!tcid) hasNonTmdb = true;
      keptFromCatalog++;
      memberRecs.set(rec.imdb_id, rec);
    }
    if (keptFromCatalog < Math.ceil(wf.catalogRecs.length * 0.75)) continue;

    for (const tcid of alignedTmdbCids) {
      const s = standaloneTmdbByCid.get(tcid);
      if (!s) continue;
      for (const r of s.d1Members) memberRecs.set(r.imdb_id, r);
      for (const { imdbId, item } of s.entries) {
        if (item.stub && !memberRecs.has(imdbId)) extraStubs.set(imdbId, item);
      }
    }
    const totalCount = memberRecs.size + extraStubs.size;
    if (totalCount < 2 || totalCount > WIKIDATA_MAX_ENTITIES) continue;
    if (!hasNonTmdb && alignedTmdbCids.length === 1) {
      const only = standaloneTmdbByCid.get(alignedTmdbCids[0]);
      if (only && totalCount <= only.entries.length) continue;
    }

    const cid = `wd:${wf.qid}`;
    const fr = ensureFranchise(cid, { name: wf.name, source: "wikidata", priority: 4 });
    for (const rec of memberRecs.values()) {
      addMember(fr, { media: rec.media, imdbId: rec.imdb_id, name: rec.title, releaseDate: rec.release_date, rec });
    }
    for (const [imdbId, item] of extraStubs.entries()) {
      addMember(fr, { media: item.media, imdbId, name: item.title, releaseDate: item.releaseDate, posterUrl: item.posterUrl || null });
    }
    const built = buildSurvivingEntries(fr);
    if (!built) continue;
    surviving.push(built);
    wikidataFranchiseCount++;
    for (const { imdbId } of built.entries) canonicalByTitle.set(imdbId, fr);
    for (const tcid of alignedTmdbCids) {
      absorbedStandaloneCids.add(tcid);
      tmdbToCanonicalCid.set(tcid, cid);
    }
  }

  // 6d. Apply deferred supplements whose anchor landed in an AniList or Wikidata franchise.
  for (const sup of deferredSupplements) {
    const targetFr = canonicalByTitle.get(String(sup.matchImdb));
    if (!targetFr) continue;
    const sIdx = surviving.findIndex((s) => s.fr.id === targetFr.id);
    if (sIdx < 0) continue;
    let changed = false;
    for (const it of sup.addImdbs) {
      const addedId = String((it && it.imdbId) || "").trim();
      if (!IMDB_RE.test(addedId) || targetFr.members.has(addedId)) continue;
      const existingOwner = canonicalByTitle.get(addedId);
      if (existingOwner && existingOwner.id !== targetFr.id) continue;
      const rec = recordsByImdb.get(addedId) || null;
      if (rec) {
        addMember(targetFr, { media: rec.media, imdbId: addedId, name: rec.title, releaseDate: rec.release_date, rec });
        changed = true;
      } else {
        const stub = stubCache.get(addedId) || await hydrateStubFromTmdb(
          { media: (it && it.media) || "tv", imdbId: addedId, name: (it && it.name) || "", releaseDate: (it && it.releaseDate) || null },
          { tmdbClient, tmdbCache, nowMs },
        );
        if (stub) {
          stubCache.set(addedId, stub);
          addMember(targetFr, { media: stub.media, imdbId: addedId, name: stub.title, releaseDate: stub.releaseDate });
          changed = true;
        }
      }
    }
    if (changed) {
      const rebuilt = buildSurvivingEntries(targetFr);
      if (rebuilt) {
        surviving[sIdx] = rebuilt;
        for (const { imdbId } of rebuilt.entries) canonicalByTitle.set(imdbId, targetFr);
      }
    }
  }

  const finalSurviving = surviving.filter((s) => !absorbedStandaloneCids.has(s.fr.id));

  // 7. Emit R2 blobs, stamp canonical `rec.collection_id`, and wire D1 `collection` relations.
  const franchiseBlobs = new Map();
  const franchiseByTitleBlobs = new Map();
  const alignedAliasesByCid = new Map();
  for (const [tmdbCid, canonicalCid] of tmdbToCanonicalCid.entries()) {
    if (tmdbCid !== canonicalCid) {
      if (!alignedAliasesByCid.has(canonicalCid)) alignedAliasesByCid.set(canonicalCid, []);
      alignedAliasesByCid.get(canonicalCid).push(tmdbCid);
    }
  }

  let stubCount = 0;
  for (const { fr, entries, stubCount: frStubs } of finalSurviving) {
    stubCount += frStubs;
    const aliases = alignedAliasesByCid.get(fr.id) || [];
    franchiseBlobs.set(fr.id, {
      name: fr.name,
      source: fr.source,
      ...(aliases.length ? { aliases } : {}),
      items: entries.map((e) => e.item),
    });
  }

  for (const [tmdbCid, canonicalCid] of tmdbToCanonicalCid.entries()) {
    if (tmdbCid !== canonicalCid && franchiseBlobs.has(canonicalCid)) {
      franchiseByTitleBlobs.set(tmdbCid, canonicalCid);
    }
  }

  for (const rec of recordsByPk.values()) {
    if (!rec.imdb_id) continue;
    const assigned = canonicalByTitle.get(rec.imdb_id);
    if (assigned && franchiseBlobs.has(assigned.id)) {
      rec.collection_id = assigned.id;
    }
  }

  for (const { fr, entries, d1Members } of finalSurviving) {
    for (const { imdbId, item: it } of entries) {
      const assigned = canonicalByTitle.get(imdbId);
      if (assigned && assigned.id === fr.id) {
        if (it.imdbId) franchiseByTitleBlobs.set(it.imdbId, fr.id);
        if (it.catalogId) franchiseByTitleBlobs.set(it.catalogId, fr.id);
      }
    }

    const ownD1 = d1Members.filter((r) => r.collection_id === fr.id).sort(compareRecords);
    if (ownD1.length >= 2) {
      for (let i = 0; i < ownD1.length; i++) {
        const cur = ownD1[i];
        let ord = 0;
        for (let j = 0; j < ownD1.length && ord < 30; j++) {
          if (i === j) continue;
          const targetPk = ownD1[j].pk;
          if (!cur.relations.some((x) => x.toPk === targetPk && x.rel === "collection")) {
            cur.relations.push({ toPk: targetPk, rel: "collection", ord: ord++ });
          }
        }
      }
    }
  }

  // A relation that was found and still made no franchise (its target is in a TVDB list this title isn't in, or the
  // group was cut to size): AniList would still answer with one, so this title isn't settled either.
  for (const rec of animeRelatedRecs) {
    if (!franchiseByTitleBlobs.has(rec.id) && !franchiseByTitleBlobs.has(rec.imdb_id)) unresolvedIds.add(rec.id);
  }

  return {
    franchiseBlobs,
    franchiseByTitleBlobs,
    unresolvedIds,
    stats: {
      franchises: franchiseBlobs.size,
      byTitleEntries: franchiseByTitleBlobs.size,
      stubs: stubCount,
      tvdbLoaded: (tvdbFranchises || []).length,
      wikidataFranchises: wikidataFranchiseCount,
    },
  };
}
