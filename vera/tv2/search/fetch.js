// Vera TV2: Search network fetch, addon catalog pooling, filtering, enrich, and marks
if (typeof __VERA_TARGET__ === "undefined" || __VERA_TARGET__ === "tv") {
  (() => {
    "use strict";
    if (typeof VERA_TV2 === "undefined" || !VERA_TV2) return;

    function createSearchFetch(ctx) {
      const {
        state,
        ranking,
        stillValid,
        viewerId,
        currentViewerSig,
        abortActiveSearch,
        applyRankAndRender,
        renderRight,
      } = ctx;
      const {
        SEARCH_POOL_LIMIT,
        SEARCH_TIMEOUT_MS,
        SEARCH_AI_TIMEOUT_MS,
        SEARCH_LATE_MS,
        SEARCH_MAX_CATALOGS,
        sanitizeAddonName,
        decodeHtmlEntities,
        veraAiCatalog,
        veraAddonNotice,
        discoverSearchCatalogs,
        buildCatalogSearchUrl,
        isRowPending,
        effectiveRowState,
      } = ranking;

      async function filterAllowed(items) {
        if (!Array.isArray(items) || !items.length) return [];
        let list = items;
        if (list.some((x) => x && x.adult === true) && !veraAdultOptIn()) list = list.filter((x) => !x || x.adult !== true);
        if (!list.length) return [];
        const keepFn = (typeof api !== "undefined" && api && api.phone && typeof api.phone.veraKeep === "function")
          ? api.phone.veraKeep.bind(api.phone)
          : (typeof window !== "undefined" && window.__dxbi && window.__dxbi.phone && typeof window.__dxbi.phone.veraKeep === "function")
            ? window.__dxbi.phone.veraKeep.bind(window.__dxbi.phone)
            : null;
        if (keepFn) {
          list = await keepFn(list).catch(() => []);
        } else if (typeof restrict !== "undefined" && restrict) {
          const kids = typeof restrict.kidsAge === "function" ? Number(restrict.kidsAge()) || 0 : 0;
          const out = [];
          for (const x of list) {
            if (!x || !x.id || !x.type) continue;
            if (typeof restrict.isHidden === "function" && restrict.isHidden(x.type, x.id)) continue;
            if (kids && !(typeof restrict.isAllowed === "function" && restrict.isAllowed(x.type, x.id))) {
              let v = typeof restrict.verdict === "function" ? restrict.verdict(x.type, x.id) : true;
              if (v === null && typeof restrict.decide === "function") {
                v = await restrict.decide(x.type, x.id).catch(() => false);
              }
              if (v !== true) continue;
            }
            out.push(x);
          }
          list = out;
        }
        if (typeof restrict !== "undefined" && restrict) {
          const kids = typeof restrict.kidsAge === "function" ? Number(restrict.kidsAge()) || 0 : 0;
          list = list.filter((x) => {
            if (!x || !x.id || !x.type) return false;
            if (typeof restrict.isHidden === "function" && restrict.isHidden(x.type, x.id)) return false;
            if (kids && !(typeof restrict.isAllowed === "function" && restrict.isAllowed(x.type, x.id)) && typeof restrict.verdict === "function") {
              if (restrict.verdict(x.type, x.id) === false) return false;
            }
            return true;
          });
        }
        return list.filter((x) => !x || x.adult !== true || veraAdultOptIn());
      }

      function hasUndecidedKidsVerdict(items) {
        if (!Array.isArray(items) || !items.length) return false;
        if (typeof restrict === "undefined" || !restrict) return false;
        const kids = typeof restrict.kidsAge === "function" ? Number(restrict.kidsAge()) || 0 : 0;
        if (!kids || typeof restrict.verdict !== "function") return false;
        for (const x of items) {
          if (!x || !x.id || !x.type || x.adult === true) continue;
          if (typeof restrict.isHidden === "function" && restrict.isHidden(x.type, x.id)) continue;
          if (typeof restrict.isAllowed === "function" && restrict.isAllowed(x.type, x.id)) continue;
          if (restrict.verdict(x.type, x.id) === null) return true;
        }
        return false;
      }

      async function resolveAddonIds(titles, seq, vid, vSig) {
        if (!Array.isArray(titles) || !titles.length) return titles;
        if (typeof veraSearch === "undefined" || !veraSearch) return titles;
        const canImdb = typeof veraSearch.imdb === "function";
        const canResolve = typeof veraSearch.resolveImdb === "function";
        const canFy = typeof veraSearch.readForYouImdb === "function";
        if (!canImdb && !canResolve && !canFy) return titles;

        const pending = [];
        for (const it of titles) {
          if (!it || !it.tmdbId || !String(it.id || "").startsWith("tmdb:")) continue;
          const media = it.type === "movie" ? "movie" : "tv";
          if (canFy) {
            const hit = veraSearch.readForYouImdb(media, it.tmdbId);
            if (hit) { it.id = hit; it.imdbId = hit; continue; }
          }
          if ((canImdb || canResolve) && pending.length < 16) {
            pending.push((async () => {
              const imdb = canImdb
                ? await veraSearch.imdb(media, it.tmdbId, () => stillValid(seq, vid, vSig)).catch(() => null)
                : await veraSearch.resolveImdb(media, it.tmdbId).catch(() => null);
              if (imdb && /^tt\d+$/.test(imdb)) {
                it.id = imdb;
                it.imdbId = imdb;
              }
            })());
          }
        }
        if (pending.length) {
          let timer = null;
          await Promise.race([
            Promise.all(pending),
            new Promise((r) => { timer = setTimeout(r, 4000); }),
          ]).finally(() => { if (timer) clearTimeout(timer); });
        }
        return titles;
      }

      function createPool(limit) {
        let active = 0;
        const queue = [];
        return async (fn) => {
          if (active >= limit) {
            await new Promise((resolve) => queue.push(resolve));
          }
          active += 1;
          try {
            return await fn();
          } finally {
            active -= 1;
            const next = queue.shift();
            if (next) next();
          }
        };
      }

      function normalizeMetaItem(m, fallbackType) {
        if (!m || !m.id || !m.name) return null;
        const id = String(m.id);
        const type = String(m.type || fallbackType || "movie");
        const name = decodeHtmlEntities(m.name);
        if (!name) return null;
        const links = Array.isArray(m.links) ? m.links : [];
        const genreLinks = links
          .filter((l) => l && l.category === "Genres" && l.name)
          .map((l) => decodeHtmlEntities(l.name));
        const rawGenres = genreLinks.length
          ? genreLinks
          : (Array.isArray(m.genres) ? m.genres : Array.isArray(m.genre) ? m.genre : [])
              .filter((g) => typeof g === "string" && g.trim())
              .map((g) => decodeHtmlEntities(g.trim()));
        const imdbLink = links.find((l) => l && l.category === "imdb" && l.name);
        const rawRating = Number(m.imdbRating || m.imdb || (imdbLink && imdbLink.name) || 0);
        const rating = Number.isFinite(rawRating) && rawRating > 0 ? rawRating : 0;
        const rawYear = String(m.year || m.releaseInfo || "").trim();
        const yearMatch = /\d{4}/.exec(rawYear);
        return {
          id,
          type,
          name,
          year: yearMatch ? yearMatch[0] : "",
          poster: m.poster || "",
          background: m.background || "",
          logo: m.logo || "",
          rating,
          genres: rawGenres,
          description: decodeHtmlEntities(m.description || ""),
          runtime: m.runtime || "",
          inList: !!m.inLibrary,
          watched: !!m.watched,
          // (filterAllowed goes by it: AdultSafetySpec.lean section 13)
          ...(veraAdultTitleMarked(m) ? { adult: true } : {}),
        };
      }

      async function fetchCatalog(url, fallbackType, timeoutMs, parentSignal) {
        if (!url || typeof fetch !== "function") {
          return { state: "Err", items: [], errorCode: null, unexpectedResponse: false };
        }
        if (parentSignal && parentSignal.aborted) {
          return { state: "Err", items: [], errorCode: null, unexpectedResponse: false, aborted: true };
        }
        let ctrl = null;
        let timer = null;
        let onParentAbort = null;
        if (typeof AbortController === "function") {
          ctrl = new AbortController();
          if (parentSignal) {
            onParentAbort = () => { try { ctrl.abort(); } catch (_) {} };
            parentSignal.addEventListener("abort", onParentAbort, { once: true });
          }
          timer = setTimeout(() => { try { ctrl.abort(); } catch (_) {} }, timeoutMs);
        }
        try {
          const resp = await fetch(url, ctrl ? { signal: ctrl.signal } : undefined);
          if (!resp || !resp.ok) {
            return { state: "Err", items: [], errorCode: resp ? resp.status : null, unexpectedResponse: false };
          }
          let body = null;
          try {
            body = await resp.json();
          } catch (_) {
            return { state: "Err", items: [], errorCode: null, unexpectedResponse: true };
          }
          if (!body || typeof body !== "object" || Array.isArray(body)) {
            return { state: "Err", items: [], errorCode: null, unexpectedResponse: true };
          }
          if (body.metas == null) {
            return { state: "Ready", items: [], errorCode: null, unexpectedResponse: false };
          }
          if (!Array.isArray(body.metas)) {
            return { state: "Err", items: [], errorCode: null, unexpectedResponse: true };
          }
          const items = [];
          for (const m of body.metas) {
            const item = normalizeMetaItem(m, fallbackType);
            if (item) items.push(item);
          }
          return { state: "Ready", items, errorCode: null, unexpectedResponse: false };
        } catch (_) {
          return { state: "Err", items: [], errorCode: null, unexpectedResponse: false };
        } finally {
          if (timer) clearTimeout(timer);
          if (parentSignal && onParentAbort) {
            try { parentSignal.removeEventListener("abort", onParentAbort); } catch (_) {}
          }
        }
      }

      function applyMarksAndDetailsToItem(it) {
        if (!it || !it.id) return;
        const m = state.marks && state.marks[it.id];
        if (m) {
          it.watched = !!m.watched;
          it.inList = !!m.inList;
        }
        const d = state.details && state.details[it.id];
        if (d && typeof d === "object") {
          if (!it.rating && typeof d.rating === "number" && d.rating > 0) it.rating = d.rating;
          if ((!it.genres || !it.genres.length) && Array.isArray(d.genres) && d.genres.length) it.genres = d.genres;
          if (d.anime === true) it.anime = true;
        }
      }

      function computeFailedAddons(rows) {
        const seen = new Set();
        const names = [];
        for (const r of rows) {
          const failed = r.state === "Err" || (Array.isArray(r.items) && r.items.some((t) => veraAddonNotice(t)));
          if (!failed) continue;
          const safe = sanitizeAddonName(r.addonName || r.name);
          const key = r.addonId ? `${r.addonId}|${safe}` : safe;
          if (seen.has(key)) continue;
          seen.add(key);
          names.push(safe);
        }
        return names;
      }

      async function readInstalledAddons() {
        try {
          const c = typeof core === "function" ? core() : null;
          if (!c || typeof c.getState !== "function") return [];
          const ctxState = await Promise.resolve(c.getState("ctx")).catch(() => null);
          return Array.isArray(ctxState && ctxState.profile && ctxState.profile.addons) ? ctxState.profile.addons : [];
        } catch (_) {
          return [];
        }
      }

      async function runSearch(query) {
        const trimmed = String(query || "").trim();
        abortActiveSearch();
        const seq = ++state.reqSeq;
        const vid = viewerId();
        const vSig = currentViewerSig();

        if (!trimmed) {
          state.rows = [];
          state.resultsFor = "";
          state.results = [];
          state.top = null;
          state.rankResult = null;
          state.details = {};
          state.marks = {};
          state.people = [];
          state.noneMatch = false;
          state.noneAnswered = false;
          state.waiting = false;
          state.latePending = false;
          state.aiPending = false;
          state.notices = 0;
          state.failedAddons = [];
          state.loading = false;
          renderRight();
          return;
        }

        state.loading = true;
        state.waiting = true;
        renderRight();

        const searchAbort = typeof AbortController === "function" ? new AbortController() : null;
        state.activeAbort = searchAbort;
        const signal = searchAbort ? searchAbort.signal : null;

        let lateFired = false;
        const runRows = [];
        const runDetails = {};
        const runMarks = {};
        let runPeople = [];
        let committed = false;
        const commitState = () => {
          if (!committed) {
            committed = true;
            state.rows = runRows;
            state.details = runDetails;
            state.marks = runMarks;
            state.people = runPeople;
          }
        };
        const marksAsked = new Set();
        const enrichDone = new Set();
        const enrichAttempts = new Map();
        const MAX_ENRICH_TRIES = 2;
        let enrichInFlight = false;
        let enrichPending = false;
        let enrichPass = 0;
        const pendingAux = new Set();

        const hasTmdb = !!(typeof apiKey === "function" ? apiKey("tmdbKey") : typeof settings !== "undefined" && (settings.tmdbKey || "").trim());
        const hasVeraSearch = typeof veraSearch !== "undefined" && veraSearch;
        const canTmdbGet = !!(hasTmdb && hasVeraSearch && typeof veraSearch.get === "function");
        const canEnrich = !!(hasTmdb && hasVeraSearch && typeof veraSearch.enrich === "function");
        const canMarks = !!(hasVeraSearch && typeof veraSearch.marks === "function");

        const triggerAuxLookups = () => {
          if (!stillValid(seq, vid, vSig)) return;
          const currentItems = state.results || [];
          if (!currentItems.length) return;

          if (canMarks) {
            const needIds = [];
            for (const it of currentItems) {
              if (it && it.id && !marksAsked.has(it.id)) {
                marksAsked.add(it.id);
                needIds.push(it.id);
              }
            }
            if (needIds.length) {
              const p = Promise.resolve(veraSearch.marks(needIds))
                .then((res) => {
                  if (!stillValid(seq, vid, vSig)) return;
                  if (res && res.marks && typeof res.marks === "object") {
                    let changed = false;
                    for (const [id, m] of Object.entries(res.marks)) {
                      runMarks[id] = m;
                      changed = true;
                    }
                    if (changed) {
                      commitState();
                      for (const it of state.results) applyMarksAndDetailsToItem(it);
                      if (state.top) applyMarksAndDetailsToItem(state.top);
                      renderRight();
                    }
                  }
                })
                .catch(() => {})
                .finally(() => pendingAux.delete(p));
              pendingAux.add(p);
            }
          }

          if (canEnrich) {
            if (enrichInFlight) {
              enrichPending = true;
            } else {
              const needItems = [];
              const batchIds = new Set();
              for (const it of currentItems) {
                if (!it || !/^tt\d+$/.test(it.id || "")) continue;
                if (Object.prototype.hasOwnProperty.call(runDetails, it.id)) continue;
                if (enrichDone.has(it.id) || batchIds.has(it.id)) continue;
                if ((enrichAttempts.get(it.id) || 0) >= MAX_ENRICH_TRIES) continue;
                batchIds.add(it.id);
                needItems.push({ id: it.id, type: it.type });
                if (needItems.length >= 48) break;
              }
              if (needItems.length) {
                enrichInFlight = true;
                const token = `tv2-${seq}-${++enrichPass}`;
                const p = Promise.resolve(veraSearch.enrich(needItems, token))
                  .then((res) => {
                    if (!stillValid(seq, vid, vSig)) return;
                    if (!res || res.superseded || !res.details || typeof res.details !== "object") return;
                    let changed = false;
                    let hasRetryableOmitted = false;
                    for (const id of batchIds) {
                      const tries = (enrichAttempts.get(id) || 0) + 1;
                      enrichAttempts.set(id, tries);
                      if (Object.prototype.hasOwnProperty.call(res.details, id)) {
                        runDetails[id] = res.details[id];
                        enrichDone.add(id);
                        changed = true;
                      } else if (tries < MAX_ENRICH_TRIES) {
                        hasRetryableOmitted = true;
                      }
                    }
                    for (const [id, det] of Object.entries(res.details)) {
                      if (!batchIds.has(id)) {
                        runDetails[id] = det;
                        enrichDone.add(id);
                        changed = true;
                      }
                    }
                    if (hasRetryableOmitted) enrichPending = true;
                    if (changed) {
                      commitState();
                      applyRankAndRender(trimmed);
                    }
                  })
                  .catch(() => {
                    for (const id of batchIds) {
                      enrichAttempts.set(id, (enrichAttempts.get(id) || 0) + 1);
                    }
                  })
                  .finally(() => {
                    pendingAux.delete(p);
                    enrichInFlight = false;
                    if (enrichPending && stillValid(seq, vid, vSig)) {
                      enrichPending = false;
                      triggerAuxLookups();
                    }
                  });
                pendingAux.add(p);
              }
            }
          }
        };

        const startLateTimer = () => {
          if (state.lateTimer) clearTimeout(state.lateTimer);
          const ms = Number.isFinite(Number(state.lateMs)) && Number(state.lateMs) >= 0 ? Number(state.lateMs) : SEARCH_LATE_MS;
          state.lateTimer = setTimeout(() => {
            state.lateTimer = null;
            if (!stillValid(seq, vid, vSig)) return;
            lateFired = true;
            let anyMarked = false;
            for (const r of runRows) {
              const eff = effectiveRowState(r);
              if (eff === "Loading" || eff === "None" || r.undecided) {
                r.late = true;
                anyMarked = true;
              }
            }
            if (anyMarked) {
              commitState();
              const rank = applyRankAndRender(trimmed);
              if (!rank.waiting) triggerAuxLookups();
            }
          }, ms);
        };

        try {
          let installedAddons = [];
          const coreApi = typeof core === "function" ? core() : null;
          if (coreApi && typeof coreApi.getState === "function") {
            installedAddons = await readInstalledAddons();
            if (!stillValid(seq, vid, vSig)) return;
          }

          const allowAi = typeof settings !== "undefined" && !!settings && settings.searchAi === true;
          const catalogRefs = discoverSearchCatalogs(installedAddons, allowAi, SEARCH_MAX_CATALOGS);
          const hasCinemeta = catalogRefs.some((ref) =>
            ref.addon.id === "com.linvo.cinemeta" || /v3-cinemeta\.strem\.io/i.test(ref.addon.transportUrl)
          );

          for (const ref of catalogRefs) {
            runRows.push({
              key: `${ref.addon.id}/${ref.catalog.type}/${ref.catalog.id}`,
              id: ref.catalog.id,
              type: ref.catalog.type,
              name: ref.catalog.name,
              addonId: ref.addon.id,
              addonName: sanitizeAddonName(ref.addon.name),
              isAi: veraAiCatalog(ref.catalog.id, ref.catalog.name),
              state: "Loading",
              rawState: "Loading",
              late: false,
              undecided: false,
              items: [],
              errorCode: null,
              unexpectedResponse: false,
            });
          }

          if (catalogRefs.length > 0) startLateTimer();

          const pool = createPool(SEARCH_POOL_LIMIT);
          const addonPromises = catalogRefs.map((ref, idx) => (async () => {
            const row = runRows[idx];
            const url = buildCatalogSearchUrl(ref.addon.transportUrl, ref.catalog.type, ref.catalog.id, trimmed);
            const fetched = row.isAi
              ? await fetchCatalog(url, ref.catalog.type, SEARCH_AI_TIMEOUT_MS, signal)
              : await pool(() => fetchCatalog(url, ref.catalog.type, SEARCH_TIMEOUT_MS, signal));
            if (!stillValid(seq, vid, vSig)) return;

            if (fetched.state === "Ready") {
              const rawItems = ref.adult ? fetched.items.map((m) => ({ ...m, adult: true })) : fetched.items;
              const kept = await filterAllowed(rawItems);
              if (!stillValid(seq, vid, vSig)) return;
              const undecided = hasUndecidedKidsVerdict(rawItems);
              row.items = kept;
              row.rawState = "Ready";
              row.undecided = undecided;
              row.state = "Ready";
              if (lateFired && undecided) row.late = true;
            } else {
              row.items = [];
              row.rawState = "Err";
              row.undecided = false;
              row.state = "Err";
              row.errorCode = fetched.errorCode;
              row.unexpectedResponse = !!fetched.unexpectedResponse;
            }
            commitState();
            const rank = applyRankAndRender(trimmed);
            if (!rank.waiting) triggerAuxLookups();
          })());

          const tmdbHits = [];
          const tmdbPromise = (async () => {
            if (!canTmdbGet) return;
            const data = await veraSearch.get("search/multi", { query: trimmed, include_adult: "false", page: 1 }).catch(() => null);
            if (!stillValid(seq, vid, vSig)) return;
            const list = data && Array.isArray(data.results) ? data.results : [];
            const people = [];
            const seenTmdb = new Set();
            for (const r of list) {
              if (!r) continue;
              if (r.media_type === "person" && r.name) {
                people.push({
                  id: r.id,
                  name: decodeHtmlEntities(r.name),
                  job: r.known_for_department || "Cast & Crew",
                  photo: r.profile_path ? `https://image.tmdb.org/t/p/w185${r.profile_path}` : "",
                });
              } else if ((r.media_type === "movie" || r.media_type === "tv") && (r.title || r.name)) {
                const type = r.media_type === "movie" ? "movie" : "series";
                const rawImdb = String(r.imdb_id || (r.external_ids && r.external_ids.imdb_id) || "");
                const isImdb = /^tt\d+$/.test(rawImdb);
                const id = isImdb ? rawImdb : `tmdb:${r.id}`;
                const key = `${type}:${id}`;
                if (seenTmdb.has(key)) continue;
                seenTmdb.add(key);
                const votes = Number(r.vote_count) || 0;
                const popularity = Number(r.popularity) || 0;
                const rating = Number(r.vote_average) || 0;
                const gIds = Array.isArray(r.genre_ids) ? r.genre_ids : [];
                const anime = gIds.includes(16) && r.original_language === "ja";
                if (isImdb && !Object.prototype.hasOwnProperty.call(runDetails, rawImdb)) {
                  runDetails[rawImdb] = {
                    votes,
                    popularity,
                    rating: votes >= 10 && rating > 0 ? Math.round(rating * 10) / 10 : null,
                    anime,
                    genres: [],
                  };
                }
                tmdbHits.push({
                  id,
                  tmdbId: r.id,
                  imdbId: isImdb ? rawImdb : null,
                  type,
                  name: decodeHtmlEntities(r.title || r.name),
                  year: String(r.release_date || r.first_air_date || "").slice(0, 4),
                  poster: r.poster_path ? `https://image.tmdb.org/t/p/w342${r.poster_path}` : "",
                  background: r.backdrop_path ? `https://image.tmdb.org/t/p/w780${r.backdrop_path}` : "",
                  rating,
                  votes,
                  popularity,
                  anime,
                  genres: [],
                });
              }
            }
            runPeople = people.slice(0, 12);
            if (committed) state.people = runPeople;
            if (runPeople.length) {
              commitState();
              state.people = runPeople;
              renderRight();
            }
          })();

          const imdbSuggestPromise = (async () => {
            const nativeFn = typeof window !== "undefined" && window.__dxbiTv && typeof window.__dxbiTv.veraFetch === "function"
              ? window.__dxbiTv.veraFetch
              : null;
            if (!nativeFn) return;
            const clean = trimmed.normalize("NFD").replace(/\p{M}+/gu, "").toLowerCase().replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 60);
            if (clean.length < 2) return;
            const bucket = /^[a-z0-9]$/.test(clean[0]) ? clean[0] : "x";
            const url = `https://v3.sg.media-imdb.com/suggestion/${bucket}/${encodeURIComponent(clean)}.json`;
            const res = await nativeFn(url, { method: "GET", headers: { Accept: "application/json" } }, 3500).catch(() => null);
            if (!stillValid(seq, vid, vSig) || !res || res.status !== 200 || !res.body) return;
            let parsed = null;
            try { parsed = JSON.parse(res.body); } catch (_) { return; }
            const arr = parsed && Array.isArray(parsed.d) ? parsed.d : [];
            const items = [];
            for (const d of arr) {
              if (!d || !/^tt\d+$/.test(String(d.id || ""))) continue;
              const qid = String(d.qid || "");
              const type = qid === "movie" || qid === "tvMovie" ? "movie" : (qid === "tvSeries" || qid === "tvMiniSeries" ? "series" : null);
              if (!type || !d.l) continue;
              const rawPoster = d.i && typeof d.i.imageUrl === "string" ? d.i.imageUrl : "";
              const poster = rawPoster.startsWith("https://") ? rawPoster.replace("._V1_.", "._V1_QL75_UX380_.") : "";
              const year = Number(d.y) >= 1880 && Number(d.y) <= 2100 ? String(d.y) : "";
              items.push({ id: String(d.id), type, name: decodeHtmlEntities(String(d.l)), year, poster, genres: [] });
            }
            if (!items.length) return;
            const keptImdb = await filterAllowed(items);
            if (!stillValid(seq, vid, vSig)) return;
            const undecided = hasUndecidedKidsVerdict(items);
            if (keptImdb.length || undecided) {
              runRows.push({
                key: "vera.imdb.suggest:multi:search",
                id: "search",
                type: "multi",
                name: "IMDb Suggestions",
                addonId: "vera.imdb.suggest",
                addonName: "IMDb",
                isAi: false,
                state: "Ready",
                rawState: "Ready",
                late: lateFired,
                undecided,
                items: keptImdb,
                errorCode: null,
                unexpectedResponse: false,
              });
              if (undecided && !lateFired && !state.lateTimer) startLateTimer();
              commitState();
              const rank = applyRankAndRender(trimmed);
              if (!rank.waiting) triggerAuxLookups();
            }
          })();

          await Promise.all([...addonPromises, tmdbPromise, imdbSuggestPromise]);
          if (!stillValid(seq, vid, vSig)) return;

          const addonTitleCount = runRows.reduce(
            (sum, r) => sum + (Array.isArray(r.items) ? r.items.filter((t) => !veraAddonNotice(t)).length : 0),
            0
          );
          const allAddonsErrored = catalogRefs.length > 0 && runRows.every((r) => effectiveRowState(r) === "Err");

          let fallbackYielded = false;
          if (addonTitleCount === 0 && tmdbHits.length > 0 && (catalogRefs.length === 0 || !allAddonsErrored)) {
            await resolveAddonIds(tmdbHits, seq, vid, vSig);
            if (!stillValid(seq, vid, vSig)) return;
            for (const it of tmdbHits) {
              if (/^tt\d+$/.test(it.id || "") && !Object.prototype.hasOwnProperty.call(runDetails, it.id)) {
                runDetails[it.id] = {
                  votes: Number(it.votes) || 0,
                  popularity: Number(it.popularity) || 0,
                  rating: it.votes >= 10 && it.rating > 0 ? Math.round(it.rating * 10) / 10 : null,
                  anime: !!it.anime,
                  genres: [],
                };
              }
            }
            const keptTmdb = await filterAllowed(tmdbHits);
            if (!stillValid(seq, vid, vSig)) return;
            const undecided = hasUndecidedKidsVerdict(tmdbHits);
            if (keptTmdb.length || undecided) {
              fallbackYielded = keptTmdb.length > 0;
              runRows.push({
                key: "tmdb/multi/search",
                id: "search",
                type: "multi",
                name: "TMDB",
                addonId: "tmdb",
                addonName: "TMDB",
                isAi: false,
                state: "Ready",
                rawState: "Ready",
                late: lateFired,
                undecided,
                items: keptTmdb,
                errorCode: null,
                unexpectedResponse: false,
              });
              if (undecided && !lateFired && !state.lateTimer) startLateTimer();
              commitState();
              applyRankAndRender(trimmed);
            }
          }

          if (addonTitleCount === 0 && !fallbackYielded && !allAddonsErrored && !hasCinemeta && typeof fetch === "function") {
            const enc = encodeURIComponent(trimmed);
            const [cmMovies, cmSeries] = await Promise.all([
              fetchCatalog(`https://v3-cinemeta.strem.io/catalog/movie/top/search=${enc}.json`, "movie", SEARCH_TIMEOUT_MS, signal),
              fetchCatalog(`https://v3-cinemeta.strem.io/catalog/series/top/search=${enc}.json`, "series", SEARCH_TIMEOUT_MS, signal),
            ]);
            if (!stillValid(seq, vid, vSig)) return;
            const cmRaw = [
              ...(cmMovies.state === "Ready" ? cmMovies.items.slice(0, 16) : []),
              ...(cmSeries.state === "Ready" ? cmSeries.items.slice(0, 16) : []),
            ];
            const cmKept = cmRaw.length ? await filterAllowed(cmRaw) : [];
            if (!stillValid(seq, vid, vSig)) return;
            if (cmKept.length) {
              runRows.push({
                key: "com.linvo.cinemeta/all/top",
                id: "top",
                type: "movie",
                name: "Cinemeta",
                addonId: "com.linvo.cinemeta",
                addonName: "Cinemeta",
                isAi: false,
                state: "Ready",
                rawState: "Ready",
                late: false,
                undecided: false,
                items: cmKept,
                errorCode: null,
                unexpectedResponse: false,
              });
            } else if (catalogRefs.length === 0 && cmMovies.state === "Err" && cmSeries.state === "Err") {
              runRows.push({
                key: "com.linvo.cinemeta/movie/top",
                id: "top",
                type: "movie",
                name: "Cinemeta",
                addonId: "com.linvo.cinemeta",
                addonName: "Cinemeta",
                isAi: false,
                state: "Err",
                rawState: "Err",
                late: false,
                undecided: false,
                items: [],
                errorCode: cmMovies.errorCode,
                unexpectedResponse: false,
              });
            }
          }

          commitState();
          state.people = runPeople;
          const finalRank = applyRankAndRender(trimmed);
          if (!finalRank.waiting && state.lateTimer) {
            clearTimeout(state.lateTimer);
            state.lateTimer = null;
          }
          triggerAuxLookups();
          if (pendingAux.size) {
            await Promise.all([...pendingAux]);
            if (!stillValid(seq, vid, vSig)) return;
          }
        } finally {
          if (state.activeAbort === searchAbort) state.activeAbort = null;
          if (stillValid(seq, vid, vSig)) {
            const stillPending = runRows.some((r) => isRowPending(effectiveRowState(r)));
            if (!stillPending && state.lateTimer) {
              clearTimeout(state.lateTimer);
              state.lateTimer = null;
            }
            state.loading = state.waiting;
            renderRight();
          }
        }
      }

      return {
        filterAllowed,
        hasUndecidedKidsVerdict,
        applyMarksAndDetailsToItem,
        computeFailedAddons,
        runSearch,
      };
    }

    VERA_TV2._parts = VERA_TV2._parts || {};
    VERA_TV2._parts.createSearchFetch = createSearchFetch;
  })();
}
