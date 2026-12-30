// Vera: the title page's More Like This (Vera's own picks: up to 20, as IMDb titles the app can open) and Trailers &
// More (its YouTube videos, trailers first). Seams: search (TMDB requests, IMDb ids, the viewer's rules), recs
// (viewer taste), tags, ai (vera/ai/more-like.js), genres.
import { resolveHost, isAdultMetaRow, audiencePolicyKey } from "./host.js";
import { tmdbImageUrl } from "./providers/tmdb-img.js";
import { createAnilistClient } from "./providers/anilist.js";
import { createTvdbClient } from "./providers/tvdb.js";
import { createMoreLikeCollections } from "./more-like/collections.js";
import { createSavedAnswers } from "./more-like/saved.js";

export function createMoreLike(deps = {}) {
  const host = resolveHost(deps.host);
  const veraSearch = deps.search;
  const veraRecs = deps.recs;
  const veraTags = deps.tags;
  const veraAi = deps.ai;
  const veraTaste = deps.taste;
  const veraSignals = deps.signals;
  const veraCatalog = deps.catalog;
  const veraVectors = deps.vectors;
  const anilist = deps.anilist || (veraTags && veraTags.anilist) || createAnilistClient({ host });
  const tvdb = deps.tvdb || (veraTags && veraTags.tvdb) || createTvdbClient({ host });
  const collections = createMoreLikeCollections({
    host, search: veraSearch, tags: veraTags, catalog: veraCatalog, anilist, tvdb,
  });
  const savedAnswers = createSavedAnswers({ host });
  const { normalizeReleaseDate, parseDateNum, chronoCompare, selectWindow } = collections;
  const semanticOn = () => !!veraVectors && host.settings().veraVectorMoreLike === true;
  const aiRerankOn = () => typeof veraAi !== "undefined" && (typeof veraAi.rerankEnabled === "function" ? veraAi.rerankEnabled() : (typeof veraAi.enabled === "function" && veraAi.enabled()));
  const audienceOf = () => {
    const cur = host.viewer && typeof host.viewer.current === "function" ? host.viewer.current() : null;
    const isKids = !!(host.viewer && typeof host.viewer.isKids === "function" && host.viewer.isKids());
    const kidsAge = host.viewer && typeof host.viewer.kidsAge === "function" ? (Number(host.viewer.kidsAge()) || 0) : 0;
    const allowAdult = !isKids && kidsAge <= 0 && !!(host.viewer && typeof host.viewer.allowAdult === "function" && host.viewer.allowAdult() === true);
    const key = host.viewer && typeof host.viewer.audienceKey === "function"
      ? host.viewer.audienceKey()
      : audiencePolicyKey({
          viewerId: (cur && cur.id) || "",
          stremioId: (cur && cur.stremioId) || "",
          isKids,
          kidsAge,
          allowAdult,
        });
    return { cur, isKids, kidsAge, allowAdult, key };
  };

  // 1:1 with `CatalogStaticSpec.liveAnimeCollectionSkipAllowed`.
  function liveAnimeCollectionSkipAllowed({ evidence, franchiseChecked, hasL2Neighbors, hasTmdbMovieCollection }) {
    return evidence === "staticMiss" && franchiseChecked === true && hasL2Neighbors === true && hasTmdbMovieCollection === false;
  }

  function localTodayIso() {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  }

  function keyFingerprint(raw) {
    const s = String(raw || "").trim();
    if (!s) return "";
    let h = 2166136261;
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return (h >>> 0).toString(36);
  }

  return {
    MORE_DEADLINE: 12000,
    KEEP_DEADLINE: 6000,
    MORE_SHOWN: 20,
    VIDEO_ORDER: ["Trailer", "Teaser", "Clip", "Featurette", "Behind the Scenes", "Bloopers", "Opening Credits"],
    // (each title's answer while the app runs: { p, expiresAt, day, tvdbFp }. The next open reads slot.p, so what a
    // background run puts there never changes a page already open. The finished ones are also saved on the device.)
    moreCache: new Map(),
    savedAnswers,
    MORE_RETRY: 10 * 60e3,
    ...collections,

    more(type, id) {
      if (!/^tt\d+$/.test(String(id || "")) || (type !== "movie" && type !== "series")) return Promise.resolve({ tmdb: true, like: [], videos: [] });
      const hasTmdbKey = !!host.apiKey("tmdbKey");
      const hasCatalogFranchise = !!(veraCatalog && typeof veraCatalog.fetchFranchise === "function");
      if (!hasTmdbKey && !hasCatalogFranchise) return Promise.resolve({ tmdb: false, like: [], videos: [] });
      const today = localTodayIso();
      const rerankSettingOn = host.settings().veraAiRerank !== false;
      const wantSemantic = semanticOn();
      const wantAi = aiRerankOn();
      const aiTag = hasTmdbKey && rerankSettingOn && typeof veraAi !== "undefined" && typeof veraAi.cacheTag === "function" ? veraAi.cacheTag() : "";
      const rawTvdbKey = hasTmdbKey && tvdb ? String(tvdb.key() || "").trim() : "";
      const hasTvdb = !!rawTvdbKey;
      const tvdbFp = keyFingerprint(rawTvdbKey);
      const allowAdult = audienceOf().allowAdult;
      const adTag = allowAdult ? ":ad" : "";
      const key = hasTmdbKey
        ? type + ":" + id + (aiTag ? ":" + aiTag : "") + (wantSemantic ? ":s" : "") + (hasTvdb ? ":tvdb" : "") + adTag
        : type + ":" + id + ":keyless" + adTag;
      const existing = this.moreCache.get(key);
      if (existing && (
        (existing.expiresAt && Date.now() >= existing.expiresAt) ||
        (existing.day && existing.day !== today) ||
        (existing.tvdbFp !== tvdbFp)
      )) {
        this.moreCache.delete(key);
      }
      if (!this.moreCache.has(key)) {
        const saved = hasTmdbKey ? savedAnswers.read(key, tvdbFp, today) : null;
        const slot = { p: null, expiresAt: 0, day: today, tvdbFp };
        this.moreCache.set(key, slot);
        const current = () => this.moreCache.get(key) === slot;
        const retryLater = () => { slot.expiresAt = Date.now() + this.MORE_RETRY; };
        const fetchFresh = () => {
          let expired = false, timer;
          const budget = hasTmdbKey ? this.MORE_DEADLINE : 2500;
          const until = Date.now() + budget;
          const valid = () => !expired && Date.now() < until;
          const fetchWork = hasTmdbKey
            ? this.moreOf(type, id, valid, until, { wantSemantic, wantAi, allowAdult })
            : this.catalogFranchiseCollection(type, id, today, valid, until, { includeAdult: allowAdult })
              .then((r) => ({ tmdb: false, like: [], videos: [], ...(r && r.collection ? { collection: r.collection } : {}), complete: !!(r && r.complete) }))
              .catch(() => ({ tmdb: false, like: [], videos: [], complete: false }));
          return Promise.race([
            fetchWork,
            new Promise((resolve) => { timer = setTimeout(() => {
              expired = true;
              resolve({ tmdb: hasTmdbKey, like: [], videos: [], complete: false });
            }, budget); }),
          ]).finally(() => { clearTimeout(timer); expired = true; });
        };
        const settle = async ({ refine, ...r }) => {
          if (current()) {
            if (r.complete) {
              slot.p = Promise.resolve(r);
              if (r.aiFailed) retryLater();
              if (hasTmdbKey) savedAnswers.write(key, tvdbFp, today, r, !!(r.aiFailed || refine));
            } else if (saved) retryLater(); // (the saved answer stays)
            else this.moreCache.delete(key);
          }
          if (!refine) return;
          // The AI's order, for the next open. It is kept (vera.moreLikeAi) even when this answer was not.
          const like = await refine().catch(() => null);
          if (!r.complete || !current()) return;
          if (!like) {
            retryLater();
            return;
          }
          const better = { ...r, like };
          slot.p = Promise.resolve(better);
          savedAnswers.write(key, tvdbFp, today, better, false);
        };
        const failed = () => {
          if (!current()) return;
          if (saved) retryLater();
          else this.moreCache.delete(key);
        };
        if (saved) slot.p = Promise.resolve(saved.answer);
        if (!saved || saved.stale) {
          const fresh = fetchFresh();
          if (!saved) slot.p = fresh;
          fresh.then(settle).catch(failed);
        }
        if (this.moreCache.size > 300) this.moreCache.delete(this.moreCache.keys().next().value);
      }
      const startAudience = audienceOf();
      const searchActive = veraSearch && typeof veraSearch.viewerStillActive === "function"
        ? veraSearch.viewerStillActive()
        : () => true;
      const active = () => searchActive() && audienceOf().key === startAudience.key;
      return this.moreCache.get(key).p.then(async ({ complete, aiFailed, refine, ...answer }) => {
        if (!active()) return { tmdb: answer.tmdb, like: [], videos: [] };
        const allowAdultNow = audienceOf().allowAdult;
        const safeLike = Array.isArray(answer.like)
          ? answer.like.filter((x) => allowAdultNow || !isAdultMetaRow(x))
          : [];
        const safeColItems = answer.collection && Array.isArray(answer.collection.items)
          ? answer.collection.items.filter((x) => allowAdultNow || !isAdultMetaRow(x))
          : [];
        const hasLike = safeLike.length > 0;
        const hasCol = !!(answer.collection && safeColItems.length >= 2);
        if (!hasLike && !hasCol) {
          const { collection: _drop, ...clean } = answer;
          return { ...clean, like: [] };
        }
        const keepWithDeadline = (list, t) => {
          if (!list || !list.length) return Promise.resolve([]);
          if (!host.hasKeep()) return Promise.resolve(list);
          let timer;
          return Promise.race([
            Promise.resolve(host.keep(list, t)),
            new Promise((resolve) => { timer = setTimeout(() => resolve([]), this.KEEP_DEADLINE); }),
          ]).finally(() => clearTimeout(timer));
        };
        const [keptLike, keptColItems] = await Promise.all([
          hasLike ? keepWithDeadline(safeLike, type) : Promise.resolve([]),
          hasCol ? keepWithDeadline(safeColItems) : Promise.resolve([]),
        ]);
        if (!active()) return { tmdb: answer.tmdb, like: [], videos: [] };
        const visibleCollection = hasCol ? this.filterCollectionForViewer(answer.collection, keptColItems) : null;
        const kept = this.excludeFromMoreLike(visibleCollection, id, keptLike);
        const known = kept.length ? await veraSearch.libraryFlags().catch(() => new Map()) : new Map();
        if (!active()) return { tmdb: answer.tmdb, like: [], videos: [] };
        // RecSys v3: per-viewer personalization overlay runs AFTER the shared cache lookup so
        // profile A's hidden/disliked titles or taste never leak into profile B's cached results.
        const nowAudience = audienceOf();
        const curV = nowAudience.cur;
        let dismissed = null;
        if (curV && !nowAudience.isKids && veraSignals && typeof veraSignals.activeDismissedIds === "function") {
          try {
            dismissed = veraSignals.activeDismissedIds(
              curV.id,
              curV.stremioId || null,
              () => (host.hasHistory() ? host.history() : null),
            );
          } catch (_) { dismissed = null; }
        }
        let viewerKept = dismissed && dismissed.size ? kept.filter((x) => !dismissed.has(x.id)) : kept;
        if (curV && !nowAudience.isKids && viewerKept.length > 1 && veraRecs && typeof veraRecs.tasteSnapshot === "function" && veraTaste && typeof veraTaste.tasteMultiInterestFit === "function") {
          let taste = null;
          try { taste = veraRecs.tasteSnapshot(); } catch (_) { taste = null; }
          const clusters = taste && Array.isArray(taste.clusters) ? taste.clusters : [];
          const multiLangs = taste && Array.isArray(taste.multiLangs) ? taste.multiLangs : [];
          const langMap = new Map(multiLangs.map((x) => [x.lang, x.share]));
          if (clusters.length || langMap.size) {
            viewerKept = viewerKept.map((x, idx) => {
              const m = x._m;
              let mult = 1;
              if (m) {
                if (clusters.length) {
                  const tuple = [0, x.name || "", "", m.g || [], x.year ? `${x.year}-01-01` : "", 0, m.v || 0, m.n || 0, m.p || 0, m.l || ""];
                  const mf = veraTaste.tasteMultiInterestFit(tuple, { clusters, type });
                  mult *= 0.88 + Math.min(0.28, mf.score * 0.55);
                }
                if (m.l && langMap.has(m.l)) mult *= 1 + Math.min(0.12, langMap.get(m.l) * 0.25);
              }
              return { x, s: (m && Number.isFinite(m.s) ? m.s : (viewerKept.length - idx)) * mult, idx };
            }).sort((a, b) => b.s - a.s || a.idx - b.idx).map((e) => e.x);
          }
        }
        const seen = (x) => !!(known.get(x.id) && known.get(x.id).watched);
        // (at most MORE_SAME of one director's or one collection's before the others, so the page isn't
        // all one director's; the rest of them after)
        const count = {};
        const first = [], later = [];
        for (const x of viewerKept.filter((x) => !seen(x))) {
          const groups = x.own || [];
          if (groups.some((g) => (count[g] || 0) >= this.MORE_SAME)) later.push(x);
          else {
            groups.forEach((g) => { count[g] = (count[g] || 0) + 1; });
            first.push(x);
          }
        }
        if (!active()) return { tmdb: answer.tmdb, like: [], videos: [] };
        const finalAllowAdult = audienceOf().allowAdult;
        const like = [...first, ...later, ...viewerKept.filter(seen)]
          .filter((x) => finalAllowAdult || !isAdultMetaRow(x))
          .slice(0, this.MORE_SHOWN)
          .map(({ own, _m, ...x }) => x);
        const { collection: _orig, ...base } = answer;
        return visibleCollection ? { ...base, collection: visibleCollection, like } : { ...base, like };
      });
    },
    async moreOf(type, id, valid = () => true, until = Date.now() + this.MORE_DEADLINE, opts = null) {
      const media = type === "movie" ? "movie" : "tv";
      const allowAdult = opts && typeof opts.allowAdult === "boolean" ? opts.allowAdult : !!(host.viewer.allowAdult && host.viewer.allowAdult());
      const today = localTodayIso();
      // Start static-hosted default-audience franchise lookup + compact ID map at t=0 in parallel with
      // TMDB /find + details so `frt -> fr` and `/s/v1/ids.json` never sit on the critical path.
      const canPrestartStatic = !!(veraCatalog
        && typeof veraCatalog.staticEnabled === "function" && veraCatalog.staticEnabled()
        && !allowAdult
        && !(host.viewer.isKids && host.viewer.isKids())
        && !(host.viewer.kidsAge && Number(host.viewer.kidsAge()) > 0));
      let catFranchiseP = null;
      let idMapP = null;
      if (canPrestartStatic) {
        if (typeof veraCatalog.fetchFranchise === "function" && /^tt\d+$/.test(id || "")) {
          const reserveMs = Math.min(5000, Math.floor(this.MORE_DEADLINE * 0.42));
          const avail = until - Date.now() - reserveMs;
          if (avail >= 400) {
            const colBudget = Math.min(this.COLLECTION_DEADLINE + this.COLLECTION_ENRICH_DEADLINE, avail);
            const colUntil = Date.now() + colBudget;
            const colValid = () => valid() && Date.now() < colUntil;
            catFranchiseP = this.catalogFranchiseCollection(type, id, today, colValid, colUntil, { includeAdult: allowAdult })
              .catch(() => ({ collection: null, tmdbIds: new Set(), tmdbByImdb: new Map(), complete: false }));
          }
        }
        if (typeof veraCatalog.ensureStaticIdMap === "function") {
          idMapP = veraCatalog.ensureStaticIdMap({
            timeoutMs: Math.max(500, Math.min(2500, until - Date.now())),
          }).catch(() => null);
        }
      }
      const restricted = () => ({ tmdb: true, like: [], videos: [], complete: false, adult: true });
      const runForId = async (tmdbId) => {
        const likeP = this.moreLike(type, media, tmdbId, valid, until, {
          ...(opts || {}),
          imdbId: id,
          ...(catFranchiseP ? { catFranchiseP } : {}),
          ...(idMapP ? { idMapP } : {}),
        }).catch(() => null);
        const videosP = this.moreVideos(media, tmdbId, allowAdult).catch(() => null);
        const like = await likeP;
        if (like && like.restricted) return restricted();
        const videosWait = Math.max(1, until - Math.min(250, Math.floor(this.MORE_DEADLINE * 0.05)) - Date.now());
        let videosTimer;
        const videos = await Promise.race([
          videosP,
          new Promise((resolve) => {
            videosTimer = setTimeout(() => resolve(null), videosWait);
            if (videosTimer && typeof videosTimer.unref === "function") videosTimer.unref();
          }),
        ]).finally(() => { clearTimeout(videosTimer); });
        const res = {
          tmdb: true,
          like: like ? like.list : [],
          videos: videos || [],
          complete: !!like && like.complete && !!videos,
          aiFailed: !!(like && like.aiFailed),
        };
        if (like && like.collection) res.collection = like.collection;
        if (like && like.refine) res.refine = like.refine;
        return res;
      };
      // Skip TMDB `/find` when `veraCatalog` already has this title's TMDB ID in cached title intel
      // or the default-audience static ID map, falling back once on stale IDs.
      const cachedIntel = veraCatalog && typeof veraCatalog.cachedTitleIntel === "function"
        ? veraCatalog.cachedTitleIntel(media, id)
        : null;
      const intelTmdbId = cachedIntel && cachedIntel.media === media && Number(cachedIntel.tmdbId) > 0
        ? Number(cachedIntel.tmdbId)
        : 0;
      const staticMapTmdbId = !intelTmdbId && canPrestartStatic && typeof veraCatalog.lookupStaticTmdbId === "function"
        ? (Number(veraCatalog.lookupStaticTmdbId(media, id)) || 0)
        : 0;
      const cachedTmdbId = intelTmdbId || staticMapTmdbId;
      let fromCat = null;
      if (cachedTmdbId > 0) {
        if (!allowAdult && intelTmdbId > 0 && isAdultMetaRow(cachedIntel)) return restricted();
        fromCat = await runForId(cachedTmdbId);
        if (!valid() || fromCat.adult || fromCat.complete || fromCat.like.length || fromCat.videos.length || fromCat.collection) return fromCat;
      }
      let found;
      try {
        found = await veraSearch.tmdbFind(id);
      } catch (_) {
        return { tmdb: true, like: [], videos: [], complete: false };
      }
      if (!valid()) return { tmdb: true, like: [], videos: [], complete: false };
      const hit = ((type === "movie" ? found && found.movie_results : found && found.tv_results) || [])[0];
      if (!allowAdult && isAdultMetaRow(hit)) return restricted();
      if (!hit || !hit.id) return { tmdb: true, like: [], videos: [], complete: true };
      if (cachedTmdbId > 0 && Number(hit.id) === cachedTmdbId) return fromCat;
      return runForId(hit.id);
    },
    // Vera's own More Like This. TMDB's recommendations alone are odd (Inception's include Dirty Mary
    // Crazy Larry, and miss Nolan's other films), so the candidates come from several places, and each
    // is scored on what it actually shares with this title:
    //   - the same collection (sequels, prequels): 3
    //   - the same director (a series: its creator): 2.5
    //   - TMDB keywords in common ("dream", "heist"): up to 2. Each keyword's titles are asked, best
    //     known first; a keyword few titles have counts more than a common one (1 / log10(10 + titles)),
    //     and one more than MORE_COMMON titles have ("kidnapping") not at all; one keyword alone counts half
    //   - TMDB's recommendations (1.5) and similar titles (0.8), less further down their lists
    //   - the genres in common: up to 1
    //   - how good it is: up to 1.5, its rating weighed by how many rated it (MORE_VOTES)
    // Titles not out yet, without a poster, or sharing no genre or with few votes (unless the same
    // collection or director) are left out. The best MORE_KEPT go on to their IMDb ids.
    MORE_VOTES: { movie: 200, series: 50 },
    MORE_KEYWORDS: 16,
    MORE_COMMON: 1500,
    MORE_STUDIO_MAX: 600,
    MORE_NETWORK_MAX: 1200,
    MORE_DEBUG: false, // (true: each title's picks and their scores in the console)
    MORE_KEPT: 30,
    MORE_SAME: 4,
    FAST_CATALOG_MIN: 12,
    async moreLike(type, media, tmdbId, valid = () => true, until = Date.now() + this.MORE_DEADLINE, opts = null) {
      if (!valid()) return { list: [], collection: null, complete: false };
      const imdbId = (opts && typeof opts.imdbId === "string" ? opts.imdbId : "") || "";
      const wantSemantic = opts && typeof opts.wantSemantic === "boolean" ? opts.wantSemantic : semanticOn();
      const wantAi = opts && typeof opts.wantAi === "boolean" ? opts.wantAi : aiRerankOn();
      const allowAdult = opts && typeof opts.allowAdult === "boolean" ? opts.allowAdult : !!(host.viewer.allowAdult && host.viewer.allowAdult());
      let catalogFailed = false;
      const nbOpts = () => ({
        sameMedia: true,
        limit: 18,
        includeAdult: allowAdult,
        timeoutMs: Math.max(500, Math.min(2500, until - Date.now())),
        onFailure: () => { catalogFailed = true; },
      });
      const canPrestartStaticNb = !allowAdult
        && !(host.viewer.isKids && host.viewer.isKids())
        && !(host.viewer.kidsAge && Number(host.viewer.kidsAge()) > 0)
        && veraCatalog && typeof veraCatalog.staticEnabled === "function" && veraCatalog.staticEnabled();
      const fetchCatNeighbors = () => (!veraCatalog || typeof veraCatalog.fetchNeighbors !== "function"
        ? Promise.resolve({ neighbors: [], semantic: [] })
        : (wantSemantic
          ? veraCatalog.fetchNeighborLists(media, tmdbId, nbOpts())
          : veraCatalog.fetchNeighbors(media, tmdbId, nbOpts()).then((neighbors) => ({ neighbors, semantic: [] }))
        ).catch(() => ((catalogFailed = true), { neighbors: [], semantic: [] })));
      // Start static-hosted default-audience neighbor fetch in parallel so static `nb` never waits on TMDB details.
      const catNeighborsP = canPrestartStaticNb ? fetchCatNeighbors() : null;
      const today = localTodayIso();
      const normTitle = (t) => String(t || "").toLowerCase().replace(/[^a-z0-9\s]/g, "").replace(/\s+/g, " ").trim();
      const stemOf = (t) => {
        const s = String(t || "").toLowerCase()
          .replace(/^(?:the|a|an)\s+/, "")
          .split(/\s*(?::| - | – | — )\s*/)[0]
          .replace(/\s+(?:part\s*)?(?:\d+|ii|iii|iv|v|vi|vii|viii|ix|x)$/i, "")
          .replace(/[^a-z0-9\s]/g, "")
          .replace(/\s+/g, " ")
          .trim();
        return s.length >= 4 ? s : null;
      };

      // Start TMDB `$media/$tmdbId` detail + static ID map immediately at t=0 in parallel with static `nb`.
      const dP = veraSearch.get(media + "/" + tmdbId, { append_to_response: "keywords,credits,recommendations,similar" });
      const idMapP = canPrestartStaticNb && veraCatalog
        ? ((opts && opts.idMapP)
          || (typeof veraCatalog.ensureStaticIdMap === "function"
            ? veraCatalog.ensureStaticIdMap({ timeoutMs: Math.max(500, Math.min(2500, until - Date.now())) }).catch(() => null)
            : null))
        : null;
      const settingsHeld = () => aiRerankOn() === wantAi && semanticOn() === wantSemantic && audienceOf().allowAdult === allowAdult;
      const emptyFr = (complete) => ({ collection: null, tmdbIds: new Set(), tmdbByImdb: new Map(), complete });
      const EXPLICIT_RELS = new Set(["collection", "prequel", "sequel", "spin_off", "side_story"]);
      const promote = (input) => (veraVectors && typeof veraVectors.promoteMoreSignals === "function"
        ? veraVectors.promoteMoreSignals(input)
        : (() => {
            const maker = !!input.hasMaker || !!input.hasCatalogMaker;
            const seriesFranchise = !!input.isSeries && !!input.sameStem && (maker || !!input.hasShowrunner);
            const collection = !!input.hasCollection || !!input.hasCatalogRel || seriesFranchise;
            const corroborated = Number(input.catalogSim) >= 300 || Number(input.semanticSim) >= 850 || !!input.hasTmdbRecOrSim;
            return { collection, maker, remake: !collection && !!input.sameExactTitle && corroborated };
          })());

      const d = await dP;
      if (!allowAdult && isAdultMetaRow(d)) return { list: [], complete: false, restricted: true };
      if (!valid()) return { list: [], collection: null, complete: false };
      const genres = (d.genres || []).map((g) => g && g.id).filter(Boolean);
      const m = this.MORE_VOTES[type];
      const hasTmdbCol = type === "movie" && d.belongs_to_collection && d.belongs_to_collection.id;
      const hasTvdb = !!(veraTags && typeof veraTags.tvdbKey === "function" && veraTags.tvdbKey());
      const hasCatalogFranchise = !!(veraCatalog && typeof veraCatalog.fetchFranchise === "function" && /^tt\d+$/.test(imdbId || ""));
      const isAnime = d.original_language === "ja" && genres.includes(16);
      const detailRecsOk = !!d && d.success !== false &&
        [d.recommendations, d.similar].every((s) => s && s.success !== false && Array.isArray(s.results));
      const words = ((d.keywords && (d.keywords.keywords || d.keywords.results)) || []).filter((k) => k && k.id).slice(0, this.MORE_KEYWORDS);
      const makers = type === "movie"
        ? [((d.credits && d.credits.crew) || []).find((c) => c && c.job === "Director")].filter((c) => c && c.id)
        : (d.created_by || []).filter((c) => c && c.id).slice(0, 2);
      const studio = (d.production_companies || []).find((c) => c && c.id);
      const network = type === "series" ? (d.networks || []).find((c) => c && c.id) : null;
      const detailAiMetaOk = !!d.credits && d.credits.success !== false && Array.isArray(d.credits.crew) &&
        !!d.keywords && d.keywords.success !== false && Array.isArray(type === "movie" ? d.keywords.keywords : d.keywords.results);
      const buildAiTarget = () => ({
        type,
        tmdbId,
        name: String(d.title || d.name || ""),
        year: String(d.release_date || d.first_air_date || "").slice(0, 4),
        genres: (d.genres || []).map((g) => g && g.name).filter(Boolean),
        lang: d.original_language || "",
        makers: makers.map((mk) => mk && mk.name).filter(Boolean),
        cast: ((d.credits && d.credits.cast) || []).slice(0, 5).map((c) => c && c.name).filter(Boolean),
        studio: (studio && studio.name) || "",
        network: (network && network.name) || "",
        keywords: words.map((w) => w && w.name).filter(Boolean),
        tagline: d.tagline || "",
        overview: d.overview || "",
      });

      // C2 Fast Path (`CatalogStaticSpec.catalogFastPathAllowed`):
      // Blend static Layer 2 + Layer 3 catalog neighbors with TMDB `recommendations` + `similar` already
      // returned in `d`, skipping the 16x keyword discover, studio, network, and credits fan-out.
      // Resolves TMDB-only recs via `/s/v1/ids.json` in ~0.01 ms with a single parallel `/external_ids`
      // fallback only for missing titles. When AI reranking is on, layers cached AI order synchronously
      // or schedules background `refine()` on top of C2 (`CatalogStaticSpec.fastPathAiRefineAllowed`).
      // Whether the candidates may come from C2 (`CatalogStaticSpec.catalogFastPathCandidatesAllowed`) and whether the
      // live collection lookup may be skipped too are separate questions.
      let preAwaitedNb = null;
      let preAwaitedFr = null;
      // Set when C2 may supply the candidates but the collection still has to be looked up live:
      // (collection, excludedTmdbIds, excludedImdbIds, collectionComplete, partialOut) => the answer, or null.
      let fastAnswer = null;
      const earlyPartialPicks = [];
      let c2EarlyFallback = false;
      if (canPrestartStaticNb && detailRecsOk && genres.length > 0) {
        const nbRes = await catNeighborsP;
        if (!valid()) return { list: [], collection: null, complete: false };
        preAwaitedNb = nbRes;
        const fastNb = (nbRes && nbRes.neighbors) || [];
        const fastSem = wantSemantic ? ((nbRes && nbRes.semantic) || []) : [];
        const hasCatalogNeighbors = fastNb.length > 0 || fastSem.length > 0;
        const standaloneMovieSafe = type === "movie" && !hasTmdbCol && !hasTvdb && !isAnime;
        if (!catalogFailed && hasCatalogNeighbors && (hasCatalogFranchise || standaloneMovieSafe)) {
          const targetTitle = String((d && (d.title || d.name)) || "");
          const targetExact = normTitle(targetTitle);
          const targetStem = stemOf(targetTitle);
          const buildFastPool = (excludedTmdbIds, excludedImdbIds) => {
            const fp = new Map();
            const addFast = (list, why, valueFn, isCatalog) => {
              (list || []).forEach((x, i) => {
                const date = String((x && (x.release_date || x.first_air_date)) || "");
                const catImdb = isCatalog && typeof x._imdbId === "string" && /^tt\d+$/.test(x._imdbId) ? x._imdbId : null;
                if (!x || !x.id || x.id === tmdbId || excludedTmdbIds.has(x.id)
                  || (catImdb && excludedImdbIds.has(catImdb))
                  || !x.poster_path || isAdultMetaRow(x) || !date || date > today) return;
                const c = fp.get(x.id) || { x, why: {}, imdbId: null };
                if (catImdb && !c.imdbId) c.imdbId = catImdb;
                if (isCatalog) {
                  if (Array.isArray(x._catalogWhy) && x._catalogWhy.length && !c.catWhy) c.catWhy = x._catalogWhy;
                  if (typeof x._catalogRel === "string" && x._catalogRel && !c.catRel) c.catRel = x._catalogRel;
                  if (Number(x._catalogSim) > 0) c.catSim = Math.max(c.catSim || 0, Number(x._catalogSim));
                  if (Number(x._semanticSim) > 0) c.semSim = Math.max(c.semSim || 0, Number(x._semanticSim));
                }
                c.why[why] = Math.max(c.why[why] || 0, valueFn(i));
                fp.set(x.id, c);
              });
            };
            addFast(d.recommendations && d.recommendations.results, "recs", (i) => 1 - i / 40, false);
            addFast(d.similar && d.similar.results, "similar", (i) => 1 - i / 40, false);
            addFast(fastNb, "catalog", (i) => Math.max(0.2, Math.min(1, (Number(fastNb[i] && fastNb[i]._catalogSim) || 500) / 1000)), true);
            if (wantSemantic && veraVectors && typeof veraVectors.semanticWeight === "function") {
              addFast(fastSem, "semantic", (i) => veraVectors.semanticWeight(fastSem[i]._semanticSim), true);
            }
            return fp;
          };
          const fastSignals = (c) => {
            const candTitle = String(c.x.title || c.x.name || "");
            const candExact = normTitle(candTitle);
            const candStem = stemOf(candTitle);
            const v = Number(c.x.vote_count) || 0;
            const shared = (c.x.genre_ids || []).filter((g) => genres.includes(g)).length;
            const promoted = promote({
              isSeries: type === "series",
              hasCollection: false,
              hasMaker: false,
              hasShowrunner: false,
              hasCatalogRel: !!(c.catRel && EXPLICIT_RELS.has(String(c.catRel))),
              hasCatalogMaker: Array.isArray(c.catWhy) && c.catWhy.some((w) => /^(?:Creator|Director):\s/.test(String(w || ""))),
              sameStem: !!(targetStem && candStem === targetStem),
              sameExactTitle: targetExact.length >= 5 && candExact === targetExact,
              catalogSim: Number(c.catSim) || 0,
              semanticSim: Number(c.semSim) || 0,
              hasTmdbRecOrSim: (c.why.recs || 0) > 0 || ((c.why.similar || 0) > 0 && shared > 0),
            });
            const own = promoted.collection || promoted.maker || promoted.remake;
            const strongCatalog = (c.why.catalog || 0) >= 0.45;
            const eligible = !!(own || strongCatalog || c.why.semantic || (shared > 0 && v >= m / 4));
            return { shared, v, promoted, eligible };
          };
          const answerFrom = async (builtCollection, excludedTmdbIds, excludedImdbIds, collectionComplete, partialOut = null) => {
            const fastPool = buildFastPool(excludedTmdbIds, excludedImdbIds);
            const recordKnownPartial = (items) => {
              if (!partialOut || partialOut.length) return;
              const seen = new Set();
              for (const c of items) {
                if (partialOut.length >= this.MORE_KEPT) break;
                const tt = c.imdbId || (veraCatalog && typeof veraCatalog.lookupStaticImdbId === "function"
                  ? veraCatalog.lookupStaticImdbId(media, c.x.id)
                  : null);
                if (!/^tt\d+$/.test(tt || "") || excludedImdbIds.has(tt) || seen.has(tt)) continue;
                seen.add(tt);
                const x = c.x;
                partialOut.push({
                  id: tt,
                  type,
                  name: String(x.title || x.name || ""),
                  year: String(x.release_date || x.first_air_date || "").slice(0, 4) || null,
                  poster: tmdbImageUrl(x.poster_path, "w342"),
                  own: c.own || [],
                });
              }
            };
            if (fastPool.size < this.FAST_CATALOG_MIN) {
              recordKnownPartial([...fastPool.values()]);
              return null;
            }
            const all = [...fastPool.values()];
            const rated = all.filter((c) => Number(c.x.vote_count) > 0);
            const mean = rated.length ? rated.reduce((n, c) => n + (Number(c.x.vote_average) || 0), 0) / rated.length : 6;
            const catalogWeight = veraVectors && Number(veraVectors.CATALOG_WEIGHT) > 0 ? Number(veraVectors.CATALOG_WEIGHT) : 1.6;
            const remakeWeight = veraVectors && Number(veraVectors.REMAKE_WEIGHT) > 0 ? Number(veraVectors.REMAKE_WEIGHT) : 3;
            const scored = all.map((c) => {
              const sig = fastSignals(c);
              if (!sig.eligible) return null;
              if (sig.promoted.collection) c.why.collection = 1;
              if (sig.promoted.maker) c.why.maker = 1;
              if (sig.promoted.remake) c.why.remake = 1;
              const weighted = (sig.v / (sig.v + m)) * (Number(c.x.vote_average) || 0) + (m / (sig.v + m)) * mean;
              const score = 3 * (c.why.collection || 0) + 2.5 * (c.why.maker || 0) + remakeWeight * (c.why.remake || 0)
                + catalogWeight * (c.why.catalog || 0) + (c.why.semantic || 0)
                + 1.5 * (c.why.recs || 0) + 0.8 * (c.why.similar || 0)
                + (sig.shared / genres.length)
                + 1.5 * Math.min(1, Math.max(0, (weighted - 5.5) / 2.5));
              return { x: c.x, imdbId: c.imdbId, score, why: c.why, catWhy: c.catWhy || null, own: [(c.why.collection || c.why.remake) && "collection", c.why.maker && "maker"].filter(Boolean) };
            }).filter(Boolean).sort((a, b) => b.score - a.score);
            const count = {};
            let fastRanked = scored.filter((c) => {
              if (c.own.some((g) => (count[g] || 0) >= this.MORE_SAME * 2)) return false;
              c.own.forEach((g) => { count[g] = (count[g] || 0) + 1; });
              return true;
            });
            if (fastRanked.length < this.FAST_CATALOG_MIN) {
              recordKnownPartial(fastRanked);
              return null;
            }
            let aiTarget = null;
            let aiOpts = null;
            let usedCachedAi = false;
            const plainFast = fastRanked;
            if (wantAi && aiRerankOn() && fastRanked.length > 1) {
              aiTarget = buildAiTarget();
              aiOpts = { semanticOn: wantSemantic && !catalogFailed, allowAdult, poolTag: "c2" };
              const known = typeof veraAi.cachedMoreLike === "function"
                ? veraAi.cachedMoreLike(aiTarget, fastRanked, aiOpts)
                : null;
              if (known) {
                fastRanked = known.list;
                usedCachedAi = true;
              }
            }
            const extraBuffer = 6;
            const resolveFastRow = async (order, rowValid, imdbDeadline) => {
              const chosen = order.slice(0, this.MORE_KEPT + extraBuffer);
              const needsMap = chosen.some((c) => !c.imdbId);
              if (needsMap && idMapP) {
                const mapWait = Math.max(0, Math.min(400, imdbDeadline - Date.now()));
                if (mapWait > 0) {
                  let mapTimer;
                  await Promise.race([
                    idMapP,
                    new Promise((resolve) => {
                      mapTimer = setTimeout(resolve, mapWait);
                      if (mapTimer && typeof mapTimer.unref === "function") mapTimer.unref();
                    }),
                  ]).finally(() => { clearTimeout(mapTimer); });
                }
                if (!rowValid()) return { list: [], ok: false, aborted: true };
              }
              let timedOut = false;
              let imdbExpired = false, imdbDone = false, imdbDropped = false, imdbTimer;
              const imdbValid = () => {
                if (rowValid() && !imdbExpired && Date.now() < imdbDeadline) return true;
                if (!imdbDone) imdbDropped = true;
                return false;
              };
              const resolved = new Array(chosen.length).fill(null);
              const failedAt = new Array(chosen.length).fill(false);
              const pending = [];
              chosen.forEach((c, i) => {
                if (c.imdbId) {
                  resolved[i] = c.imdbId;
                  return;
                }
                const fromMap = veraCatalog && typeof veraCatalog.lookupStaticImdbId === "function"
                  ? veraCatalog.lookupStaticImdbId(media, c.x.id)
                  : null;
                if (fromMap && /^tt\d+$/.test(fromMap)) {
                  c.imdbId = fromMap;
                  resolved[i] = fromMap;
                } else if (imdbValid()) {
                  pending.push(
                    veraSearch.imdb(media, c.x.id, imdbValid)
                      .then((tt) => {
                        if (/^tt\d+$/.test(tt || "")) c.imdbId = tt;
                        resolved[i] = tt;
                      })
                      .catch(() => { failedAt[i] = true; }),
                  );
                } else {
                  failedAt[i] = true;
                }
              });
              if (pending.length) {
                const waitMs = Math.max(0, imdbDeadline - Date.now());
                await Promise.race([
                  Promise.all(pending),
                  new Promise((resolve) => {
                    imdbTimer = setTimeout(() => {
                      imdbExpired = true;
                      timedOut = true;
                      resolve();
                    }, waitMs);
                    if (imdbTimer && typeof imdbTimer.unref === "function") imdbTimer.unref();
                  }),
                ]).finally(() => { clearTimeout(imdbTimer); imdbExpired = true; });
                imdbDone = true;
                if (imdbDropped || Date.now() >= imdbDeadline) timedOut = true;
              }
              if (!rowValid()) return { list: [], ok: false, aborted: true };
              const seenTt = new Set();
              const list = [];
              let anyIncludedFailed = false;
              for (let i = 0; i < chosen.length && list.length < this.MORE_KEPT; i++) {
                if (failedAt[i]) { anyIncludedFailed = true; continue; }
                const tt = resolved[i];
                if (!/^tt\d+$/.test(tt || "")) {
                  if (timedOut) anyIncludedFailed = true;
                  continue;
                }
                if (excludedImdbIds.has(tt) || seenTt.has(tt)) continue;
                seenTt.add(tt);
                const c = chosen[i];
                const x = c.x;
                const reason = (c.why.collection || c.why.remake) ? "Same universe"
                  : (Array.isArray(c.catWhy) && c.catWhy.length) ? String(c.catWhy.slice(0, 2).join(" · ")).slice(0, 38)
                  : c.why.semantic ? "Similar story and mood" : "";
                list.push({
                  id: tt,
                  type,
                  name: String(x.title || x.name || ""),
                  year: String(x.release_date || x.first_air_date || "").slice(0, 4) || null,
                  poster: tmdbImageUrl(x.poster_path, "w342"),
                  own: c.own,
                  _m: {
                    s: 1 - 0.5 * (list.length / Math.max(1, Math.min(this.MORE_KEPT, chosen.length) - 1)),
                    g: Array.isArray(x.genre_ids) ? x.genre_ids.slice(0, 6) : [],
                    l: x.original_language || "",
                    v: Number(x.vote_average) || 0,
                    n: Number(x.vote_count) || 0,
                    p: Number(x.popularity) || 0,
                  },
                  ...(reason ? { reason } : {}),
                });
              }
              const ok = !anyIncludedFailed && (list.length >= this.MORE_KEPT || !timedOut);
              return { list, ok, aborted: false };
            };
            // Keep enough of the budget for a discover fallback: when slow `/external_ids` lookups leave fewer than
            // FAST_CATALOG_MIN picks, they must not use up the outer deadline and lose the collection with it.
            const softMargin = Math.min(500, Math.floor(this.MORE_DEADLINE * 0.1));
            const fallbackReserve = Math.min(3000, Math.floor(this.MORE_DEADLINE / 3));
            const idStart = Date.now();
            const initDeadline = Math.min(until - softMargin, idStart + Math.max(300, Math.min(2500, until - fallbackReserve - idStart)));
            const initRow = await resolveFastRow(fastRanked, valid, initDeadline);
            if (initRow.aborted || !valid()) return { list: [], collection: null, complete: false };
            if (initRow.list.length >= this.FAST_CATALOG_MIN) {
              const held = settingsHeld();
              const fastComplete = collectionComplete && initRow.ok && held && (!wantAi || detailAiMetaOk);
              let refine = null;
              if (wantAi && aiRerankOn() && !usedCachedAi && fastComplete && aiTarget && plainFast.length > 1) {
                const tasteArgs = veraRecs && typeof veraRecs.viewerTaste === "function" ? veraRecs.viewerTaste() : {};
                const askAi = (aiUntil, aiValid) => veraAi.rerankMoreLike(aiTarget, plainFast, {
                  ...tasteArgs, ...aiOpts, deadline: aiUntil, valid: aiValid, cacheWrite: true,
                });
                refine = async () => {
                  const aiUntil = Date.now() + this.MORE_DEADLINE;
                  const aiValid = () => Date.now() < aiUntil && settingsHeld();
                  if (!aiValid()) return null;
                  const res = await askAi(aiUntil, aiValid);
                  if (!res || !res.applied || !aiValid()) return null;
                  const better = await resolveFastRow(res.list, aiValid, aiUntil - softMargin);
                  return !better.aborted && better.ok && better.list.length >= this.FAST_CATALOG_MIN && aiValid()
                    ? better.list
                    : null;
                };
              }
              return {
                list: initRow.list,
                collection: builtCollection,
                complete: fastComplete,
                aiFailed: false,
                ...(refine ? { refine } : {}),
              };
            }
            if (partialOut) {
              partialOut.length = 0;
              partialOut.push(...initRow.list);
            }
            // Too little time left for the full path: C2's own picks, marked incomplete.
            const minFallbackMs = Math.min(2000, Math.floor(this.MORE_DEADLINE / 4));
            if (until - Date.now() < minFallbackMs && (builtCollection || initRow.list.length > 0)) {
              return { list: initRow.list, collection: builtCollection, complete: false, aiFailed: false };
            }
            return null;
          };
          const seedExclImdb = new Set(/^tt\d+$/.test(imdbId || "") ? [imdbId] : []);
          const prePool = buildFastPool(new Set(), seedExclImdb);
          let preEligible = 0;
          for (const c of prePool.values()) {
            if (fastSignals(c).eligible) preEligible++;
          }
          if (preEligible >= this.FAST_CATALOG_MIN) {
            const availMs = until - Date.now() - 5000;
            const frP = (opts && opts.catFranchiseP)
              || (hasCatalogFranchise
                ? (availMs >= 400
                  ? this.catalogFranchiseCollection(type, imdbId, today, valid, Date.now() + Math.min(2000, availMs), { includeAdult: false })
                    .catch(() => emptyFr(false))
                  : Promise.resolve(emptyFr(false)))
                : Promise.resolve(emptyFr(true)));
            const frRes = await frP;
            if (!valid()) return { list: [], collection: null, complete: false };
            preAwaitedFr = frRes;
            const builtCollection = (frRes && frRes.collection) || null;
            // The catalog's own Collection, or a standalone movie with no TMDB collection, TVDB or anime source: nothing
            // is left to look up live.
            if (frRes && frRes.complete && (builtCollection || standaloneMovieSafe)) {
              const excludedImdbIds = new Set(seedExclImdb);
              if (builtCollection) {
                for (const item of this.previewCollectionWindow(builtCollection)) excludedImdbIds.add(item.id);
              }
              const fast = await answerFrom(builtCollection, new Set(frRes.tmdbIds || []), excludedImdbIds, true, earlyPartialPicks);
              if (fast) return fast;
              c2EarlyFallback = true;
            } else {
              fastAnswer = answerFrom;
            }
          }
        }
      }

      let complete = detailRecsOk && detailAiMetaOk;
      const soft = (p) => p.catch(() => ((complete = false), null));
      // (kept apart from `complete`: C2's answer rests on the collection being complete, not on the credits and
      // keywords only the full path reads)
      let colOk = true;
      const softCol = (p) => p.catch(() => ((colOk = false), null));

      const resolveCollectionInner = async (colValid, colUntil, onTmdbReady = null) => {
        let catFranchiseComplete = true;
        let skipLiveAnilist = false;
        if (hasCatalogFranchise) {
          const catRes = preAwaitedFr
            ? preAwaitedFr
            : opts && opts.catFranchiseP
              ? await opts.catFranchiseP
              : await this.catalogFranchiseCollection(type, imdbId, today, colValid, colUntil, { includeAdult: allowAdult });
          if (catRes && catRes.collection) return catRes;
          if (!catRes || !catRes.complete) catFranchiseComplete = false;
          // Skip live AniList when the catalog build already evaluated this anime's AniList relations with no
          // unresolved edges. Live TVDB still runs when configured (unofficial fan lists), and series creators
          // are still asked for sibling shows below.
          else if (isAnime) {
            const evidence = canPrestartStaticNb && typeof veraCatalog.franchiseEvidence === "function"
              ? veraCatalog.franchiseEvidence(imdbId)
              : "unavailable";
            const proof = {
              evidence,
              hasL2Neighbors: !!(preAwaitedNb && Array.isArray(preAwaitedNb.neighbors) && preAwaitedNb.neighbors.length),
              hasTmdbMovieCollection: !!hasTmdbCol,
            };
            // (the title's own shard is only asked for when the rest already allows it)
            if (liveAnimeCollectionSkipAllowed({ ...proof, franchiseChecked: true }) && typeof veraCatalog.fetchTitleIntelStatic === "function") {
              const intel = await veraCatalog.fetchTitleIntelStatic(media, imdbId, {
                timeoutMs: Math.max(1, Math.min(1200, colUntil - Date.now())),
              }).catch(() => null);
              if (liveAnimeCollectionSkipAllowed({
                ...proof,
                franchiseChecked: !!intel && intel.franchiseChecked === true && !intel.collectionId,
              })) {
                skipLiveAnilist = true;
                if (!hasTvdb && !hasTmdbCol) return emptyFr(true);
              }
            }
          }
        }
        const resolveTmdbCol = async () => {
          const col = await softCol(veraSearch.get("collection/" + d.belongs_to_collection.id));
          if (!colValid() || !col || !Array.isArray(col.parts)) return { collection: null, tmdbIds: new Set(), tmdbByImdb: new Map(), rawParts: null, complete: colValid() };
          const parts = col.parts.filter((x) => x && x.id && (!isAdultMetaRow(x) || allowAdult));
          const sortedParts = parts.slice().sort((a, b) => {
            const da = parseDateNum(a.release_date);
            const db = parseDateNum(b.release_date);
            if (da != null && db != null) return da - db || a.id - b.id;
            if (da != null) return -1;
            if (db != null) return 1;
            return a.id - b.id;
          });
          const windowedParts = selectWindow(
            this.COLLECTION_RAW_MAX_ITEMS,
            sortedParts,
            (x) => x.id === tmdbId,
            (x) => {
              const rd = normalizeReleaseDate(x.release_date);
              return !!(rd && rd.length === 10 && rd > today);
            },
          );
          const partImdb = await Promise.all(windowedParts.map((x) => (
            x.id === tmdbId && /^tt\d+$/.test(imdbId || "")
              ? Promise.resolve(imdbId)
              : veraSearch.imdb("movie", x.id, colValid).catch(() => ((colOk = false), null))
          )));
          if (!colValid()) return { collection: null, tmdbIds: new Set(), tmdbByImdb: new Map(), rawParts: null, complete: false };
          const raw = [];
          const tmdbByImdb = new Map();
          windowedParts.forEach((x, i) => {
            const tt = partImdb[i];
            if (!/^tt\d+$/.test(tt || "")) return;
            tmdbByImdb.set(tt, x.id);
            raw.push({
              id: tt,
              type: "movie",
              name: String(x.title || x.name || ""),
              releaseDate: x.release_date || null,
              poster: tmdbImageUrl(x.poster_path, "w342", { validate: true }),
              ...(isAdultMetaRow(x) ? { adult: true } : {}),
            });
          });
          const built = this.buildCollection(col.name || d.belongs_to_collection.name, type, imdbId, today, raw, this.COLLECTION_RAW_MAX_ITEMS, null, { requireCurrent: true });
          const shownTmdbIds = new Set();
          if (built) {
            for (const item of this.previewCollectionWindow(built)) {
              const tid = tmdbByImdb.get(item.id);
              if (tid) shownTmdbIds.add(tid);
            }
          }
          const out = { collection: built, tmdbIds: shownTmdbIds, tmdbByImdb, rawParts: col.parts, complete: true };
          if (typeof onTmdbReady === "function") onTmdbReady(out);
          return out;
        };

        if (hasTmdbCol) {
          if (!(hasTvdb && /^tt\d+$/.test(imdbId || ""))) {
            const tmdbRes = await resolveTmdbCol();
            return { ...tmdbRes, complete: !!(tmdbRes.complete && catFranchiseComplete) };
          }
          const tvdbWait = Math.max(300, Math.min(this.COLLECTION_DEADLINE, colUntil - Date.now() - 350));
          const tvdbUntil = Date.now() + tvdbWait;
          let tvdbExpired = false, tvdbTimer;
          const tvdbValid = () => colValid() && !tvdbExpired && Date.now() < tvdbUntil;
          const tvdbP = Promise.race([
            this.tvdbCollection(type, imdbId, d, today, tvdbValid, tvdbUntil, { officialOnly: true, includeAdult: allowAdult })
              .catch(() => ({ collection: null, tmdbIds: new Set(), tmdbByImdb: new Map(), complete: false })),
            new Promise((resolve) => {
              tvdbTimer = setTimeout(() => {
                tvdbExpired = true;
                resolve({ collection: null, tmdbIds: new Set(), tmdbByImdb: new Map(), complete: false });
              }, tvdbWait);
              if (tvdbTimer && typeof tvdbTimer.unref === "function") tvdbTimer.unref();
            }),
          ]).finally(() => { clearTimeout(tvdbTimer); tvdbExpired = true; });
          const [tmdbRes, tvdbRes] = await Promise.all([resolveTmdbCol(), tvdbP]);
          const merged = this.mergeMovieCollections(tmdbRes.collection, tvdbRes.collection, type, imdbId, today, this.COLLECTION_RAW_MAX_ITEMS);
          const combinedMap = new Map(tvdbRes.tmdbByImdb || []);
          for (const [k, v] of tmdbRes.tmdbByImdb || []) combinedMap.set(k, v);
          const shownTmdbIds = new Set();
          if (merged) {
            for (const item of this.previewCollectionWindow(merged)) {
              if (item.type === type) {
                const tid = combinedMap.get(item.id);
                if (tid) shownTmdbIds.add(tid);
              }
            }
          }
          const tvdbUsedOrMissing = !tvdbRes.collection || merged !== tmdbRes.collection;
          return {
            collection: merged,
            tmdbIds: shownTmdbIds,
            rawParts: tmdbRes.rawParts,
            complete: !!(catFranchiseComplete && tmdbRes.complete && (!tvdbUsedOrMissing || tvdbRes.complete)),
          };
        }
        let colComplete = catFranchiseComplete;
        const noCollection = () => ({ collection: null, tmdbIds: new Set(), tmdbByImdb: new Map(), complete: false });
        const picked = (r) => ({ collection: r.collection, tmdbIds: r.tmdbIds || new Set(), tmdbByImdb: r.tmdbByImdb || new Map(), complete: colComplete });
        const askTvdb = hasTvdb && /^tt\d+$/.test(imdbId || "");
        const askAnilist = !skipLiveAnilist && isAnime && /^tt\d+$/.test(imdbId || "");
        // Asked side by side, TVDB still first in line (`CatalogStaticSpec.resolveParallelAnimeCollection`): what AniList
        // says, a failure too, only counts when TVDB has no list.
        let aniDropped = false;
        const aniValid = () => colValid() && !aniDropped;
        const startAnilist = () => this.anilistCollection(type, imdbId, d, today, aniValid, colUntil, { includeAdult: allowAdult }).catch(noCollection);
        let aniP = askTvdb && askAnilist && colValid() ? startAnilist() : null;
        if (askTvdb) {
          const tvdbUntil = askAnilist
            ? Math.min(colUntil, Date.now() + Math.max(1500, Math.floor((colUntil - Date.now()) * 0.6)))
            : Math.max(Date.now() + 300, colUntil - 350);
          const tvdbValid = () => colValid() && Date.now() < tvdbUntil;
          const tvdbRes = await this.tvdbCollection(type, imdbId, d, today, tvdbValid, tvdbUntil, { includeAdult: allowAdult })
            .catch(noCollection);
          if (!tvdbRes.complete) colComplete = false;
          if (tvdbRes.collection) {
            aniDropped = true;
            return picked(tvdbRes);
          }
        }
        if (!aniP && askAnilist && colValid()) aniP = startAnilist();
        if (aniP) {
          const aniRes = await aniP;
          if (!aniRes.complete) colComplete = false;
          if (aniRes.collection) return picked(aniRes);
        }
        return { collection: null, tmdbIds: new Set(), complete: colComplete && catFranchiseComplete };
      };

      const resolveCollection = async () => {
        // Reuse an already-resolved static catalog collection before checking the live-collection time
        // budget (`CatalogStaticSpec.preawaited_catalog_collection_survives_any_budget`).
        if (preAwaitedFr && preAwaitedFr.collection) {
          if (!preAwaitedFr.complete) colOk = false;
          return { ...preAwaitedFr, fromCatalog: true };
        }
        if (!hasCatalogFranchise && !hasTmdbCol && !(hasTvdb && /^tt\d+$/.test(imdbId || "")) && !(isAnime && /^tt\d+$/.test(imdbId || ""))) {
          return { collection: null, tmdbIds: new Set() };
        }
        const reserveMs = Math.min(5000, Math.floor(this.MORE_DEADLINE * 0.42));
        const totalCap = this.COLLECTION_DEADLINE + this.COLLECTION_ENRICH_DEADLINE;
        const available = until - Date.now() - reserveMs;
        if (available < 400) {
          colOk = false;
          return { collection: null, tmdbIds: new Set() };
        }
        const colBudget = Math.min(totalCap, available);
        const colUntil = Date.now() + colBudget;
        let colTimedOut = false;
        let timer;
        let latestTmdb = null;
        const colValid = () => valid() && !colTimedOut && Date.now() < colUntil;
        const outcome = await Promise.race([
          resolveCollectionInner(colValid, colUntil, (r) => { latestTmdb = r; }),
          new Promise((resolve) => {
            timer = setTimeout(() => {
              colTimedOut = true;
              resolve(latestTmdb ? { ...latestTmdb, complete: false } : { collection: null, tmdbIds: new Set(), complete: false });
            }, colBudget);
            if (timer && typeof timer.unref === "function") timer.unref();
          }),
        ]).finally(() => { clearTimeout(timer); colTimedOut = true; });
        if (!outcome || !outcome.complete) colOk = false;
        return outcome || { collection: null, tmdbIds: new Set() };
      };

      const makerCredits = (softly) => Promise.all(makers.map((mk) => softly(veraSearch.get("person/" + mk.id + "/" + media + "_credits"))));
      const candidateFanOut = (knownCredits = null) => Promise.all([
        studio ? soft(veraSearch.get("discover/" + media, { with_companies: studio.id, sort_by: "vote_count.desc" })) : null,
        network ? soft(veraSearch.get("discover/" + media, { with_networks: network.id, sort_by: "vote_count.desc" })) : null,
        knownCredits || makerCredits(soft),
        Promise.all(words.map((k) => soft(veraSearch.get("discover/" + media, { with_keywords: k.id, sort_by: "vote_count.desc" })))),
        preAwaitedNb || catNeighborsP || fetchCatNeighbors(),
      ]);
      // With C2's candidates in hand only the collection is looked up here, plus a series' creators' credits, which
      // find its siblings. Otherwise the whole candidate fan-out runs next to it.
      const [colOutcome, firstFanOut, colCredits] = await Promise.all([
        resolveCollection(),
        (fastAnswer || c2EarlyFallback) ? null : candidateFanOut(),
        fastAnswer && type === "series" ? makerCredits(softCol) : null,
      ]);
      let fanOut = firstFanOut;
      if (!valid()) return { list: [], collection: null, complete: false };
      const targetTitle = String(d.title || d.name || "");
      const targetExact = normTitle(targetTitle);
      const targetStem = stemOf(targetTitle);

      let builtCollection = colOutcome && colOutcome.collection ? colOutcome.collection : null;
      const excludedTmdbIds = new Set(colOutcome && colOutcome.tmdbIds ? colOutcome.tmdbIds : []);
      const tmdbByImdb = new Map(colOutcome && colOutcome.tmdbByImdb ? colOutcome.tmdbByImdb : []);
      if (tmdbId > 0 && /^tt\d+$/.test(imdbId || "")) tmdbByImdb.set(imdbId, tmdbId);
      const excludedImdbIds = new Set();
      if (/^tt\d+$/.test(imdbId || "")) excludedImdbIds.add(imdbId);
      if (builtCollection) {
        for (const item of this.previewCollectionWindow(builtCollection)) excludedImdbIds.add(item.id);
      }

      // Anchor-canonical series franchise resolution:
      // 1) When TVDB has no list for the current title (e.g. Avatar: Seven Havens, Power: Origins,
      //    Adventure Time), discover same-creator same-stem siblings and, if an earlier anchor exists,
      //    ask TVDB once for the anchor's franchise list so unlisted sequels inherit the canonical
      //    franchise heading and TVDB member list.
      // 2) For any series collection (TVDB or standalone), derive franchise stems from the current
      //    title, collection base name, and earliest anchor series, scan one peer series's creators
      //    (anchor on non-anchor pages; newest sibling on TVDB/AniList anchor pages — bounded to O(1)
      //    extra TMDB calls; arbitrary multi-hop graphs belong in precomputed `/v1/franchise`), and
      //    merge same-creator sequels (including same-medium `Original Series Creator` spinoffs while
      //    rejecting non-narrative specials and remakes).
      const rebuildExclusions = () => {
        excludedImdbIds.clear();
        excludedTmdbIds.clear();
        if (/^tt\d+$/.test(imdbId || "")) excludedImdbIds.add(imdbId);
        if (builtCollection) {
          for (const item of this.previewCollectionWindow(builtCollection)) {
            excludedImdbIds.add(item.id);
            if (item.type === type) {
              const tid = tmdbByImdb.get(item.id);
              if (tid) excludedTmdbIds.add(tid);
            }
          }
        }
      };
      if (type === "series" && /^tt\d+$/.test(imdbId || "") && valid() && !(colOutcome && colOutcome.fromCatalog)) {
        const siblingCredits = (fanOut ? fanOut[2] : colCredits) || [];
        const siblingNeighbors = ((fanOut ? fanOut[4] : preAwaitedNb) || {}).neighbors || [];
        const extraReserveMs = Math.min(4000, Math.floor(this.MORE_DEADLINE * 0.35));
        const extraBudget = Math.min(
          3500,
          Math.floor(this.MORE_DEADLINE * 0.30),
          Math.max(0, until - extraReserveMs - Date.now()),
        );
        const extraDeadline = Date.now() + extraBudget;
        let extraExpired = false, extraDropped = false, extraTimer;
        if (extraBudget > 0) {
          extraTimer = setTimeout(() => { extraExpired = true; }, extraBudget);
          if (extraTimer && typeof extraTimer.unref === "function") extraTimer.unref();
        } else {
          extraExpired = true;
        }
        const extraValid = () => {
          if (valid() && !extraExpired && Date.now() < extraDeadline) return true;
          extraDropped = true;
          return false;
        };
        const awaitBounded = (promise) => {
          const waitMs = Math.max(0, extraDeadline - Date.now());
          if (!waitMs || !extraValid()) {
            colOk = false;
            return Promise.resolve(null);
          }
          let t;
          return Promise.race([
            promise,
            new Promise((resolve) => {
              t = setTimeout(() => {
                extraExpired = true;
                colOk = false;
                resolve(null);
              }, waitMs);
              if (t && typeof t.unref === "function") t.unref();
            }),
          ]).finally(() => { clearTimeout(t); });
        };

        const exactTitles = new Set();
        if (targetExact) exactTitles.add(targetExact);
        const addCollectionExactTitles = (col) => {
          if (!col || !Array.isArray(col.items)) return;
          for (const it of col.items) {
            const nt = normTitle(it && it.name);
            if (nt) exactTitles.add(nt);
          }
        };
        addCollectionExactTitles(builtCollection);

        const curPosterUrl = tmdbImageUrl(d.poster_path, "w342", { validate: true });
        const currentEntry = {
          id: imdbId,
          type: "series",
          name: targetTitle,
          releaseDate: d.first_air_date || d.release_date || null,
          poster: curPosterUrl,
        };

        const collectExtras = (creditsList, stems) => {
          const extraByTmdb = new Map();
          if (!stems.length) return extraByTmdb;
          const addExtra = (x) => {
            if (!x || !x.id || x.id === tmdbId || (isAdultMetaRow(x) && !allowAdult) || excludedTmdbIds.has(x.id)) return;
            if (x._imdbId && excludedImdbIds.has(x._imdbId)) return;
            const cStem = stemOf(x.name || x.title);
            if (!cStem || !stems.some((st) => this.stemMatches(cStem, st))) return;
            const prev = extraByTmdb.get(x.id);
            if (!prev || (!prev._imdbId && x._imdbId) || (!prev.poster_path && x.poster_path)) {
              extraByTmdb.set(x.id, prev ? { ...prev, ...x, _imdbId: x._imdbId || prev._imdbId } : x);
            }
          };
          for (const made of creditsList) {
            if (!made || !Array.isArray(made.crew)) continue;
            for (const c of made.crew) {
              if (!c) continue;
              const cExact = normTitle(c.name || c.title);
              const sameExact = !!(cExact && exactTitles.has(cExact));
              if (this.seriesCreditEligible(c.job, c.episode_count, genres, c.genre_ids, sameExact)) {
                addExtra(c);
              }
            }
          }
          for (const nb of siblingNeighbors) {
            if (!nb) continue;
            const hasCatMaker = Array.isArray(nb._catalogWhy) && nb._catalogWhy.some((w) => /^(?:Creator|Director):\s/.test(String(w || "")));
            if (hasCatMaker && this.seriesCreditEligible("Creator", null, genres, nb.genre_ids, false)) {
              addExtra(nb);
            }
          }
          return extraByTmdb;
        };

        const resolveExtraEntries = async (extraByTmdb) => {
          if (!extraByTmdb.size) return { entries: [], byImdb: new Map(), rawByImdb: new Map() };
          const extras = [...extraByTmdb.values()].slice(0, 8);
          const extraImdbs = new Array(extras.length).fill(null);
          const pending = [];
          extras.forEach((x, i) => {
            if (typeof x._imdbId === "string" && /^tt\d+$/.test(x._imdbId)) {
              extraImdbs[i] = x._imdbId;
            } else if (extraValid()) {
              pending.push(
                veraSearch.imdb("tv", x.id, extraValid)
                  .then((tt) => { extraImdbs[i] = tt; })
                  .catch(() => { colOk = false; }),
              );
            } else {
              colOk = false;
            }
          });
          if (pending.length) {
            await awaitBounded(Promise.all(pending));
            if (extraDropped || Date.now() >= extraDeadline) colOk = false;
          }
          const entries = [];
          const byImdb = new Map();
          const rawByImdb = new Map();
          extras.forEach((x, i) => {
            const tt = extraImdbs[i];
            if (!/^tt\d+$/.test(tt || "") || excludedImdbIds.has(tt)) return;
            byImdb.set(tt, x.id);
            rawByImdb.set(tt, x);
            entries.push({
              id: tt,
              type: "series",
              name: String(x.name || x.title || ""),
              releaseDate: x.first_air_date || x.release_date || null,
              poster: tmdbImageUrl(x.poster_path, "w342", { validate: true }),
            });
          });
          return { entries, byImdb, rawByImdb };
        };

        try {
          let hasExternalCollection = !!builtCollection;
          // Pass 1: When current title had no TVDB collection, find same-creator same-stem siblings
          // and, if an earlier anchor series is found, upgrade through the anchor's TVDB franchise.
          if (!builtCollection && targetStem) {
            const initialCands = collectExtras(siblingCredits, [targetStem]);
            const { entries: resolvedExtras, byImdb: extraTmdbByImdb, rawByImdb } = await resolveExtraEntries(initialCands);
            if (!valid()) return { list: [], collection: null, complete: false };
            if (resolvedExtras.length > 0) {
              for (const [k, v] of extraTmdbByImdb) tmdbByImdb.set(k, v);
              const sortedAll = [currentEntry, ...resolvedExtras]
                .map((e) => ({ ...e, releaseDate: normalizeReleaseDate(e.releaseDate) }))
                .sort(chronoCompare);
              const earliest = sortedAll[0];
              const fallbackBase = (earliest && earliest.name ? earliest.name : targetTitle).split(":")[0].trim() || targetTitle;
              const fallbackName = `${fallbackBase} Collection`;
              let anchorCol = null;
              if (earliest && earliest.id !== imdbId) {
                if (hasCatalogFranchise) {
                  if (extraValid() && extraDeadline - Date.now() >= 250) {
                    const anchorCat = await awaitBounded(
                      this.catalogFranchiseCollection("series", earliest.id, today, extraValid, extraDeadline, { includeAdult: allowAdult })
                        .catch(() => ({ collection: null, tmdbIds: new Set(), tmdbByImdb: new Map(), complete: false })),
                    );
                    if (!anchorCat || !anchorCat.complete) colOk = false;
                    if (anchorCat && anchorCat.collection) {
                      anchorCol = anchorCat.collection;
                      hasExternalCollection = true;
                      for (const tid of anchorCat.tmdbIds || []) excludedTmdbIds.add(tid);
                      for (const [k, v] of anchorCat.tmdbByImdb || []) tmdbByImdb.set(k, v);
                    }
                  } else {
                    colOk = false;
                  }
                }
                if (!anchorCol && hasTvdb) {
                  if (extraValid() && extraDeadline - Date.now() >= 800) {
                    const rawAnchor = rawByImdb.get(earliest.id);
                    const anchorDetails = {
                      id: extraTmdbByImdb.get(earliest.id) || 0,
                      name: earliest.name,
                      first_air_date: earliest.releaseDate,
                      poster_path: rawAnchor && rawAnchor.poster_path ? rawAnchor.poster_path : null,
                    };
                    const anchorTvdb = await awaitBounded(
                      this.tvdbCollection("series", earliest.id, anchorDetails, today, extraValid, extraDeadline, { includeAdult: allowAdult })
                        .catch(() => ({ collection: null, tmdbIds: new Set(), tmdbByImdb: new Map(), complete: false })),
                    );
                    if (!anchorTvdb || !anchorTvdb.complete) colOk = false;
                    if (anchorTvdb && anchorTvdb.collection) {
                      anchorCol = anchorTvdb.collection;
                      hasExternalCollection = true;
                      for (const tid of anchorTvdb.tmdbIds || []) excludedTmdbIds.add(tid);
                      for (const [k, v] of anchorTvdb.tmdbByImdb || []) tmdbByImdb.set(k, v);
                    }
                  } else {
                    colOk = false;
                  }
                }
              }
              const adopted = this.adoptAnchorTvdbCollection(
                anchorCol,
                earliest ? earliest.id : imdbId,
                fallbackName,
                currentEntry,
                resolvedExtras,
                imdbId,
                today,
                this.COLLECTION_RAW_MAX_ITEMS,
              );
              if (adopted) {
                builtCollection = adopted;
                addCollectionExactTitles(builtCollection);
                for (const item of this.previewCollectionWindow(builtCollection)) {
                  excludedImdbIds.add(item.id);
                  const tid = tmdbByImdb.get(item.id);
                  if (tid) excludedTmdbIds.add(tid);
                }
              }
            }
          }

          // Pass 2: For any series collection (TVDB or standalone), scan current + anchor creators
          // across all franchise stems (current title, collection base name, and earliest anchor series).
          if (builtCollection && valid()) {
            const anchor = this.pickAnchorSeries(builtCollection);
            const stemInputs = [
              targetTitle,
              this.stripCollectionSuffix(builtCollection.name),
              anchor && anchor.name,
            ];
            const franchiseStems = [];
            for (const s of stemInputs) {
              const st = stemOf(s);
              if (st && !franchiseStems.includes(st)) franchiseStems.push(st);
            }
            const creatorCredits = [...siblingCredits];
            const seenMakerIds = new Set(makers.map((mk) => Number(mk && mk.id)).filter((id) => id > 0));
            const newestOtherSeries = hasExternalCollection
              ? ([...(builtCollection.items || [])].reverse().find((x) => x && x.type === "series" && x.id !== imdbId) || null)
              : null;
            const peerSeries = anchor && anchor.id !== imdbId ? anchor : newestOtherSeries;
            const peerTmdbId = peerSeries ? tmdbByImdb.get(peerSeries.id) : null;
            if (peerTmdbId > 0) {
              if (extraValid() && extraDeadline - Date.now() >= 250) {
                const peerDet = await awaitBounded(softCol(veraSearch.get("tv/" + peerTmdbId)));
                if (!valid()) return { list: [], collection: null, complete: false };
                const peerMakerIds = ((peerDet && peerDet.created_by) || [])
                  .map((c) => Number(c && c.id))
                  .filter((id) => id > 0 && !seenMakerIds.has(id))
                  .slice(0, 2);
                if (peerMakerIds.length) {
                  if (extraValid()) {
                    const peerMade = await awaitBounded(
                      Promise.all(peerMakerIds.map((mkId) => softCol(veraSearch.get("person/" + mkId + "/tv_credits")))),
                    );
                    if (Array.isArray(peerMade)) {
                      for (const mRes of peerMade) if (mRes) creatorCredits.push(mRes);
                    }
                  } else {
                    colOk = false;
                  }
                }
              } else {
                colOk = false;
              }
            }
            if (valid() && franchiseStems.length) {
              const extraCands = collectExtras(creatorCredits, franchiseStems);
              const { entries: resolvedExtras, byImdb: extraTmdbByImdb } = await resolveExtraEntries(extraCands);
              if (!valid()) return { list: [], collection: null, complete: false };
              if (resolvedExtras.length > 0) {
                const baseEntries = builtCollection.items.map((it) => ({
                  id: it.id,
                  type: it.type,
                  name: it.name,
                  year: it.year,
                  releaseDate: it.releaseDate,
                  poster: it.poster,
                }));
                const merged = this.buildCollection(builtCollection.name, "series", imdbId, today, [...baseEntries, ...resolvedExtras], this.COLLECTION_RAW_MAX_ITEMS);
                if (merged) {
                  builtCollection = merged;
                  for (const [k, v] of extraTmdbByImdb) tmdbByImdb.set(k, v);
                  for (const item of this.previewCollectionWindow(merged)) {
                    excludedImdbIds.add(item.id);
                    const tid = tmdbByImdb.get(item.id);
                    if (tid) excludedTmdbIds.add(tid);
                  }
                }
              }
            }
          }
        } finally {
          clearTimeout(extraTimer);
          extraExpired = true;
        }
        rebuildExclusions();
      }

      if (fastAnswer || c2EarlyFallback) {
        const partialPicks = fastAnswer ? [] : earlyPartialPicks;
        if (fastAnswer) {
          const fast = await fastAnswer(builtCollection, excludedTmdbIds, excludedImdbIds, colOk, partialPicks);
          if (fast) return fast;
        }
        // Too few of C2's candidates were left beside the collection: bound the discover fallback to the soft
        // deadline (`CatalogStaticSpec.resolveC2Fallback`) so slow discover never blows the outer timeout and
        // drops an already-resolved collection.
        const softMargin = Math.min(500, Math.floor(this.MORE_DEADLINE * 0.1));
        const fanOutWait = Math.max(0, until - softMargin - Date.now());
        if (fanOutWait <= 0) {
          return { list: partialPicks, collection: builtCollection, complete: false, aiFailed: false };
        }
        let fanOutTimedOut = false, fanOutTimer;
        const racedFanOut = await Promise.race([
          candidateFanOut(colCredits),
          new Promise((resolve) => {
            fanOutTimer = setTimeout(() => { fanOutTimedOut = true; resolve(null); }, fanOutWait);
            if (fanOutTimer && typeof fanOutTimer.unref === "function") fanOutTimer.unref();
          }),
        ]).finally(() => { clearTimeout(fanOutTimer); });
        if (!valid()) return { list: [], collection: null, complete: false };
        if (fanOutTimedOut || !racedFanOut) {
          return { list: partialPicks, collection: builtCollection, complete: false, aiFailed: false };
        }
        fanOut = racedFanOut;
      }
      const [byStudio, byNetwork, madeList, byWord, { neighbors: catNeighbors, semantic }] = fanOut;
      if (catalogFailed || !colOk) complete = false;

      const pool = new Map();
      const add = (list, why, value) => (list || []).forEach((x, i) => {
        const date = String((x && (x.release_date || x.first_air_date)) || "");
        if (!x || !x.id || x.id === tmdbId || excludedTmdbIds.has(x.id) || (x._imdbId && excludedImdbIds.has(x._imdbId)) || !x.poster_path || (isAdultMetaRow(x) && !allowAdult) || !date || date > today) return;
        const c = pool.get(x.id) || { x, why: {} };
        if (x._imdbId && !c.x._imdbId) c.x = { ...c.x, _imdbId: x._imdbId };
        if (Array.isArray(x._catalogWhy) && x._catalogWhy.length && !c.catWhy) c.catWhy = x._catalogWhy;
        if (typeof x._catalogRel === "string" && x._catalogRel && !c.catRel) c.catRel = x._catalogRel;
        if (Number(x._catalogSim) > 0) c.catSim = Math.max(c.catSim || 0, Number(x._catalogSim));
        if (Number(x._semanticSim) > 0) c.semSim = Math.max(c.semSim || 0, Number(x._semanticSim));
        const v = typeof value === "function" ? value(i) : value;
        c.why[why] = why === "words" ? (c.why[why] || 0) + v : Math.max(c.why[why] || 0, v);
        if (why === "words") c.hits = (c.hits || 0) + 1;
        pool.set(x.id, c);
      });
      if (!builtCollection && colOutcome && Array.isArray(colOutcome.rawParts)) add(colOutcome.rawParts, "collection", 1);
      add(d.recommendations && d.recommendations.results, "recs", (i) => 1 - i / 40);
      add(d.similar && d.similar.results, "similar", (i) => 1 - i / 40);
      for (const made of madeList) {
        if (!made || !Array.isArray(made.crew)) continue;
        if (type === "movie") {
          const theirs = made.crew.filter((c) => c && c.job === "Director").sort((a, b) => (Number(b.vote_count) || 0) - (Number(a.vote_count) || 0));
          add(theirs.slice(0, 15), "maker", 1);
        } else {
          // On TMDB, a series creator's other shows often appear in tv_credits under Executive Producer
          // or Writer rather than Creator (e.g. David Simon on The Wire -> Treme / Show Me a Hero).
          const created = made.crew.filter((c) => c && c.job === "Creator").sort((a, b) => (Number(b.vote_count) || 0) - (Number(a.vote_count) || 0));
          add(created.slice(0, 15), "maker", 1);
          const runner = made.crew.filter((c) => c && (c.job === "Executive Producer" || c.job === "Writer") && (c.episode_count == null || Number(c.episode_count) >= 2))
            .sort((a, b) => (Number(b.vote_count) || 0) - (Number(a.vote_count) || 0));
          add(runner.slice(0, 15), "showrunner", 0.75);
        }
      }
      // Focused production studio (e.g. Sunrise, Syncopy, A24, Blown Deadline) & prestige network (e.g. HBO),
      // gated by total_results so giant multi-thousand-title distributors do not dilute matches.
      if (byStudio) {
        const total = Number(byStudio.total_results) || 0;
        if (total > 0 && total <= this.MORE_STUDIO_MAX) add(byStudio.results, "studio", 1 / Math.log10(10 + total));
      }
      if (byNetwork) {
        const total = Number(byNetwork.total_results) || 0;
        if (total > 0 && total <= this.MORE_NETWORK_MAX) add(byNetwork.results, "network", 1 / Math.log10(10 + total));
      }
      // (a keyword more than MORE_COMMON known titles share, like "rescue", says nothing)
      byWord.forEach((r) => {
        const total = Number(r && r.total_results) || 0;
        if (r && total <= this.MORE_COMMON) add(r.results, "words", 1 / Math.log10(10 + total));
      });
      // Add catalog neighbors LAST so native TMDB candidate metadata wins when a title appears in both,
      // while merging `_imdbId`, `catWhy`, and the cross-DB similarity score seamlessly.
      add(catNeighbors, "catalog", (i) => Math.max(0.2, Math.min(1, (Number(catNeighbors[i] && catNeighbors[i]._catalogSim) || 500) / 1000)));
      add(semantic, "semantic", (i) => veraVectors.semanticWeight(semantic[i]._semanticSim));
      const all = [...pool.values()];
      const rated = all.filter((c) => Number(c.x.vote_count) > 0);
      const mean = rated.length ? rated.reduce((n, c) => n + (Number(c.x.vote_average) || 0), 0) / rated.length : 6;
      const catalogWeight = veraVectors && Number(veraVectors.CATALOG_WEIGHT) > 0 ? Number(veraVectors.CATALOG_WEIGHT) : 1.6;
      const remakeWeight = veraVectors && Number(veraVectors.REMAKE_WEIGHT) > 0 ? Number(veraVectors.REMAKE_WEIGHT) : 3;
      const scored = all
        .map((c) => {
          const candTitle = String(c.x.title || c.x.name || "");
          const candExact = normTitle(candTitle);
          const candStem = stemOf(candTitle);
          const v = Number(c.x.vote_count) || 0;
          const shared = (c.x.genre_ids || []).filter((g) => genres.includes(g)).length;
          const promoted = promote({
            isSeries: type === "series",
            hasCollection: (c.why.collection || 0) > 0,
            hasMaker: (c.why.maker || 0) > 0,
            hasShowrunner: (c.why.showrunner || 0) > 0,
            hasCatalogRel: !!(c.catRel && EXPLICIT_RELS.has(String(c.catRel))),
            hasCatalogMaker: Array.isArray(c.catWhy) && c.catWhy.some((w) => /^(?:Creator|Director):\s/.test(String(w || ""))),
            sameStem: !!(targetStem && candStem === targetStem),
            sameExactTitle: targetExact.length >= 5 && candExact === targetExact,
            catalogSim: Number(c.catSim) || 0,
            semanticSim: Number(c.semSim) || 0,
            hasTmdbRecOrSim: (c.why.recs || 0) > 0 || ((c.why.similar || 0) > 0 && shared > 0),
          });
          if (promoted.collection && !(c.why.collection > 0)) c.why.collection = 1;
          if (promoted.maker && !(c.why.maker > 0)) c.why.maker = 1;
          if (promoted.remake) c.why.remake = 1;
          const own = c.why.collection || c.why.maker || c.why.remake;
          const strongCatalog = (c.why.catalog || 0) >= 0.45;
          if (!own && !strongCatalog && !c.why.semantic && (!shared || v < m / 4)) return null;
          const weighted = (v / (v + m)) * (Number(c.x.vote_average) || 0) + (m / (v + m)) * mean;
          const makerBoost = Math.max(c.why.maker || 0, c.why.showrunner || 0);
          const studioBoost = Math.min(1.2, 2 * (c.why.studio || 0));
          const networkBoost = Math.min(0.8, 1.5 * (c.why.network || 0));
          const score = 3 * (c.why.collection || 0) + 2.5 * makerBoost + remakeWeight * (c.why.remake || 0) + studioBoost + networkBoost
            + 2 * Math.min(1, ((c.why.words || 0) * (c.hits > 1 ? 1 : 0.5)) / 1.2)
            + catalogWeight * (c.why.catalog || 0) + (c.why.semantic || 0)
            + 1.5 * (c.why.recs || 0) + 0.8 * (c.why.similar || 0) + (genres.length ? shared / genres.length : 0.5)
            + 1.5 * Math.min(1, Math.max(0, (weighted - 5.5) / 2.5));
          const pure = !c.why.recs && !c.why.similar && !c.why.words && !c.why.catalog && !c.why.semantic && !c.why.remake;
          return { x: c.x, score, why: c.why, catWhy: c.catWhy || null, own: [(c.why.collection || c.why.remake) && "collection", (c.why.maker || c.why.showrunner) && "maker", pure && c.why.studio && "studio", pure && c.why.network && "network"].filter(Boolean) };
        })
        .filter(Boolean)
        .sort((a, b) => b.score - a.score);
      if (this.MORE_DEBUG) {
        console.log("[vera-more] " + (d.title || d.name) + " words " + JSON.stringify(words.map((k, i) => [k.name, byWord[i] && byWord[i].total_results])));
        console.log("[vera-more] " + (d.title || d.name) + " " + JSON.stringify(scored.slice(0, 20).map((c) => [c.x.title || c.x.name, Math.round(c.score * 100) / 100, Object.fromEntries(Object.entries(c.why).map(([k, v]) => [k, Math.round(v * 100) / 100]))])));
      }
      // (no more than MORE_SAME * 2 of one director's or one collection's go on: enough for MORE_SAME
      // after the ones this viewer watched)
      const count = {};
      let ranked = scored.filter((c) => {
        if (c.own.some((g) => (count[g] || 0) >= this.MORE_SAME * 2)) return false;
        c.own.forEach((g) => { count[g] = (count[g] || 0) + 1; });
        return true;
      });
      // (moreOf/moreLike stays 100% profile-agnostic so moreCache can safely share TMDB + AI work across viewers;
      // per-viewer exclusions & multi-interest taste personalization run in more() after cache lookup.)

      // The AI order (REV 79). The page never waits for it: an order the AI already gave is used at once, otherwise
      // refine() asks for one after the page has its answer, and more() keeps it for the next open.
      if (!settingsHeld()) complete = false;
      let askAi = null;
      if (wantAi && aiRerankOn() && ranked.length > 1) {
        const target = buildAiTarget();
        const aiOpts = { semanticOn: wantSemantic && !catalogFailed, allowAdult };
        const known = typeof veraAi.cachedMoreLike === "function" ? veraAi.cachedMoreLike(target, ranked, aiOpts) : null;
        if (known) ranked = known.list;
        else if (complete) {
          const plain = ranked;
          askAi = (aiUntil, aiValid) => veraAi.rerankMoreLike(target, plain, {
            ...veraRecs.viewerTaste(), ...aiOpts, deadline: aiUntil, valid: aiValid, cacheWrite: true,
          });
        }
      }
      // Gently warm multi-DB tags for top 6 picks in the background (BOTH AI and deterministic modes)
      if (typeof veraTags !== "undefined") {
        const mJobs = [];
        for (const c of ranked.slice(0, 6)) {
          if (!c || !c.x || !c.x.id) continue;
          mJobs.push({
            key: `${media}/${c.x.id}`,
            type,
            tmdbId: c.x.id,
            title: String(c.x.title || c.x.name || ""),
            isAnime: c.x.original_language === "ja" && Array.isArray(c.x.genre_ids) && c.x.genre_ids.includes(16),
            full: aiRerankOn(),
          });
        }
        if (mJobs.length) veraTags.warm(mJobs, (p, q) => veraSearch.get(p, q));
      }
      // (TMDB's own ids: each one's IMDb id, asked together; titles without one or in the collection are left out.
      // Soft sub-deadline stops queuing before MORE_DEADLINE so slow connections return partial picks + trailers instead of blanking out.)
      const extraSlots = builtCollection && !excludedTmdbIds.size ? Math.min(8, builtCollection.items.length) : 0;
      const explainWhy = (why, catWhy) => {
        if (!why) return "";
        if (why.collection || why.remake) return "Same universe";
        if (why.maker || why.showrunner) {
          if (Array.isArray(catWhy) && catWhy.some((w) => /^(?:Creator|Director):\s/.test(String(w || "")))) {
            return String(catWhy.slice(0, 2).join(" · ")).slice(0, 38);
          }
          const mk = makers[0] && makers[0].name;
          return mk ? `Same creator · ${String(mk).slice(0, 26)}` : "Same creator";
        }
        if (why.studio && studio && studio.name) return `Same studio · ${String(studio.name).slice(0, 24)}`;
        if (why.network && network && network.name) return `Same network · ${String(network.name).slice(0, 24)}`;
        if (Array.isArray(catWhy) && catWhy.length) return String(catWhy.slice(0, 2).join(" · ")).slice(0, 38);
        if (why.words && why.words >= 0.4) return "Shared themes";
        if (why.semantic) return "Similar story and mood";
        return "";
      };
      const rowOf = async (order, rowValid, rowUntil) => {
        let ok = true;
        const chosen = order.slice(0, this.MORE_KEPT + extraSlots);
        const picks = chosen.map((c) => c.x);
        const softMargin = Math.min(500, Math.floor(this.MORE_DEADLINE * 0.1));
        const imdbDeadline = rowUntil - softMargin;
        let imdbExpired = false, imdbDone = false, imdbDropped = false, imdbTimer;
        const imdbValid = () => {
          if (rowValid() && !imdbExpired && Date.now() < imdbDeadline) return true;
          if (!imdbDone) imdbDropped = true;
          return false;
        };
        const imdb = new Array(picks.length).fill(null);
        const pending = [];
        picks.forEach((x, i) => {
          if (x && typeof x._imdbId === "string" && /^tt\d+$/.test(x._imdbId)) {
            imdb[i] = x._imdbId;
          } else {
            const fromMap = canPrestartStaticNb && veraCatalog && typeof veraCatalog.lookupStaticImdbId === "function"
              ? veraCatalog.lookupStaticImdbId(media, x && x.id)
              : null;
            if (fromMap && /^tt\d+$/.test(fromMap)) {
              imdb[i] = fromMap;
            } else if (imdbValid()) {
              pending.push(
                veraSearch.imdb(media, x.id, imdbValid)
                  .then((tt) => { imdb[i] = tt; })
                  .catch(() => { ok = false; }),
              );
            } else {
              ok = false;
            }
          }
        });
        if (pending.length) {
          const waitMs = Math.max(0, imdbDeadline - Date.now());
          await Promise.race([
            Promise.all(pending),
            new Promise((resolve) => {
              imdbTimer = setTimeout(() => {
                imdbExpired = true;
                ok = false;
                resolve();
              }, waitMs);
              if (imdbTimer && typeof imdbTimer.unref === "function") imdbTimer.unref();
            }),
          ]).finally(() => { clearTimeout(imdbTimer); imdbExpired = true; });
          imdbDone = true;
          if (imdbDropped || Date.now() >= imdbDeadline) ok = false;
        }
        const out = [];
        picks.forEach((x, i) => {
          const tt = imdb[i];
          if (!/^tt\d+$/.test(tt || "") || excludedImdbIds.has(tt) || out.some((o) => o.id === tt)) return;
          const reason = explainWhy(chosen[i].why, chosen[i].catWhy);
          out.push({
            id: tt,
            type,
            name: String(x.title || x.name || ""),
            year: String(x.release_date || x.first_air_date || "").slice(0, 4) || null,
            poster: tmdbImageUrl(x.poster_path, "w342"),
            own: chosen[i].own, // (the director's or collection's: see more())
            ...(isAdultMetaRow(x) ? { adult: true } : {}),
            // Base score follows the final post-AI rank order so equal taste multipliers preserve AI reranking
            _m: {
              s: 1 - 0.5 * (i / Math.max(1, picks.length - 1)),
              g: Array.isArray(x.genre_ids) ? x.genre_ids.slice(0, 6) : [],
              l: x.original_language || "",
              v: Number(x.vote_average) || 0,
              n: Number(x.vote_count) || 0,
              p: Number(x.popularity) || 0,
            },
            ...(reason ? { reason } : {}),
          });
        });
        return { list: out.slice(0, this.MORE_KEPT), ok };
      };
      const row = await rowOf(ranked, valid, until);
      if (!row.ok) complete = false;
      if (!valid()) return { list: [], collection: null, complete: false };
      if (audienceOf().allowAdult !== allowAdult) complete = false;
      // (null = no AI order this time)
      const refine = askAi && (async () => {
        const aiUntil = Date.now() + this.MORE_DEADLINE;
        const aiValid = () => Date.now() < aiUntil && settingsHeld();
        if (!aiValid()) return null;
        const res = await askAi(aiUntil, aiValid);
        if (!res || !res.applied || !aiValid()) return null;
        const better = await rowOf(res.list, aiValid, aiUntil);
        return better.ok && aiValid() ? better.list : null;
      });
      return { list: row.list, collection: builtCollection, complete, aiFailed: false, ...(refine ? { refine } : {}) };
    },
    async moreVideos(media, tmdbId, allowAdult = audienceOf().allowAdult) {
      const r = await veraSearch.get(media + "/" + tmdbId + "/videos", { include_video_language: "en,null" });
      const showAdult = allowAdult && audienceOf().allowAdult;
      if (!showAdult && isAdultMetaRow(r)) return [];
      const rank = (t) => {
        const i = this.VIDEO_ORDER.indexOf(t);
        return i < 0 ? this.VIDEO_ORDER.length : i;
      };
      const seen = new Set();
      return ((r && r.results) || [])
        .filter((v) => v && (showAdult || !isAdultMetaRow(v)) && v.site === "YouTube" && /^[\w-]{6,20}$/.test(String(v.key || "")))
        .sort((a, b) => rank(a.type) - rank(b.type) || (b.official === true) - (a.official === true) || String(b.published_at || "").localeCompare(String(a.published_at || "")))
        .filter((v) => !seen.has(v.key) && seen.add(v.key)) // (one video listed twice: once)
        .slice(0, 20)
        .map((v) => ({ key: v.key, name: String(v.name || v.type || "Video"), type: String(v.type || "Video") }));
    },
  };
}
