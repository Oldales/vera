      // Vera: a film's About and cast for the phone's title page (vera/android/VeraFilmPage.kt); null
      // when there's nothing (not an IMDb title, or Cinemeta didn't answer)
      async veraAbout(type, id) {
        if (!/^tt\d+$/.test(String(id || "")) || (type !== "movie" && type !== "series")) return null;
        // (kept per TMDB + TVDB key fingerprint; keys themselves are never stored in cache keys)
        const token = apiKey("tmdbKey");
        const tvdbKey = apiKey("tvdbKey");
        const fp = (s) => { let h = 0; for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0; return h.toString(36); };
        const key = "veraAbout:v7:" + type + ":" + id + (token ? ":t" + fp(token) : "") + (tvdbKey ? ":v" + fp(tvdbKey) : "");
        const cached = readCached(key);
        if (cached !== undefined) return cached;
        // (an answer missing what a source that failed would have given is kept 30 minutes, not META_TTL's 3 days)
        const cacheBox = typeof globalThis !== "undefined" ? globalThis : {};
        const short = cacheBox.__veraAboutShort || (cacheBox.__veraAboutShort = new Map());
        const recent = short.get(key);
        if (recent && Date.now() < recent.exp) return recent.out;
        // (shaky: a request that failed, timed out or was refused for now; a 404 is an answer)
        let shaky = false;
        const get = (url, init, ms) => fetch(url, { ...(init || {}), signal: AbortSignal.timeout(ms) })
          .then((r) => { if (!r.ok && r.status !== 404) shaky = true; return r.ok ? r.json() : null; })
          .catch(() => { shaky = true; return null; });
        const mediaKind = type === "movie" ? "movie" : "tv";
        let catFailed = false;
        const catPromise = typeof veraCatalog !== "undefined" && veraCatalog && typeof veraCatalog.fetchTitleIntel === "function"
          ? veraCatalog.fetchTitleIntel(mediaKind, id, { timeoutMs: 2200, onFailure: () => { catFailed = true; } })
            .then((t) => (t && t.media === mediaKind ? t : null))
            .catch(() => { catFailed = true; return null; })
          : null;
        const j = await get("https://v3-cinemeta.strem.io/meta/" + type + "/" + id + ".json", null, 7000);
        const m = j && j.meta;
        if (!m) return null;
        // Wait at most 350 ms past Cinemeta so a slow catalog never stalls TMDB on Desktop/TV
        const catEarly = catPromise ? await Promise.race([
          catPromise,
          new Promise((resolve) => setTimeout(() => resolve(null), 350)),
        ]) : null;
        const list = (v) => (Array.isArray(v) ? v : typeof v === "string" && v ? v.split(/,\s*/) : []).map((x) => String(x).trim()).filter(Boolean);
        const out = {
          writers: list(m.writer).slice(0, 4),
          creators: type === "series" ? list(m.creator).slice(0, 8) : [],
          status: typeof m.status === "string" ? m.status : null,
          released: typeof m.released === "string" ? m.released : null,
          country: typeof m.country === "string" ? m.country : null,
          awards: typeof m.awards === "string" ? m.awards : null,
          heroPoster: null,
          logo: null,
          tmdbScore: null,
          certification: null,
          seasonPosters: {},
          // (Japanese animation: the phone shows its studio, not the TV network)
          anime: list(m.genres).some((g) => /^animation$/i.test(g)) && /\bjapan\b/i.test(String(m.country || "")),
          networks: [],
          companies: [],
          directorItems: [],
          creatorItems: [],
          release: null,
          cast: list(m.cast).slice(0, 15).map((name) => ({ id: null, name, character: null, photo: null })),
        };
        let tmdbOriginCountries = [];
        const safeHttps = (u) => (typeof u === "string" && /^https:\/\//.test(u) ? u : null);
        const addBrand = (arr, item) => {
          if (!item || !item.name) return;
          const low = item.name.toLowerCase();
          if (arr.some((x) => x.name.toLowerCase() === low || (item.id && x.id === item.id))) return;
          arr.push(item);
        };
        let keep = true;
        let tmdbAnswered = false;
        // 1st source: TMDB (textless heroPoster, clearLogo, season posters, networks/companies, cast/crew IDs & photos, rating)
        if (token) {
          const bearer = token.startsWith("eyJ");
          const withKey = (url) => (bearer ? url : url + (url.includes("?") ? "&" : "?") + "api_key=" + encodeURIComponent(token));
          const init = bearer ? { headers: { Authorization: "Bearer " + token } } : {};
          const kind = type === "movie" ? "movie" : "tv";
          const extra = type === "series" ? "credits,images,content_ratings" : "credits,images,release_dates";
          const catTmdbId = catEarly && Number.isInteger(Number(catEarly.tmdbId)) && Number(catEarly.tmdbId) > 0 ? Number(catEarly.tmdbId) : 0;
          let found = null;
          let hit = null;
          let info = null;
          if (catTmdbId) {
            info = await get(withKey("https://api.themoviedb.org/3/" + kind + "/" + catTmdbId + "?append_to_response=" + extra + "&include_image_language=en,null"), init, 5000);
            if (info) { found = {}; hit = { id: catTmdbId }; }
          }
          if (!info) {
            found = await get(withKey("https://api.themoviedb.org/3/find/" + id + "?external_source=imdb_id"), init, 5000);
            hit = found && ((kind === "movie" ? found.movie_results : found.tv_results) || [])[0];
            if (hit && hit.id && hit.id !== catTmdbId) {
              info = await get(withKey("https://api.themoviedb.org/3/" + kind + "/" + hit.id + "?append_to_response=" + extra + "&include_image_language=en,null"), init, 5000);
            }
          }
          tmdbAnswered = !!info;
          const credits = info && info.credits;
          if (info && Number(info.vote_count) >= 10 && Number(info.vote_average) > 0) {
            out.tmdbScore = (Math.round(Number(info.vote_average) * 10) / 10).toFixed(1);
          }
          if (type === "series" && info) {
            if (Array.isArray(info.created_by) && info.created_by.length) {
              out.creators = info.created_by.map((p) => String(p.name || "")).filter(Boolean);
              out.creatorItems = info.created_by.filter((p) => p && p.name).slice(0, 6).map((p) => ({
                id: Number(p.id) || null,
                name: String(p.name),
                photo: /^\/[\w.-]+$/.test(p.profile_path || "") ? "https://image.tmdb.org/t/p/w185" + p.profile_path : null,
              }));
            }
            if (typeof info.status === "string") out.status = info.status;
            if (!out.released && typeof info.first_air_date === "string") out.released = info.first_air_date;
            if (!out.country && Array.isArray(info.origin_country)) out.country = info.origin_country.join(", ");
            for (const s of Array.isArray(info.seasons) ? info.seasons : []) {
              if (s && Number.isInteger(s.season_number) && /^\/[\w.-]+$/.test(s.poster_path || "")) {
                out.seasonPosters[String(s.season_number)] = "https://image.tmdb.org/t/p/w342" + s.poster_path;
              }
            }
            for (const n of Array.isArray(info.networks) ? info.networks : []) {
              if (n && n.name) addBrand(out.networks, {
                id: Number(n.id) || null,
                kind: "network",
                name: String(n.name),
                logo: /^\/[\w.-]+$/.test(n.logo_path || "") ? "https://image.tmdb.org/t/p/w300" + n.logo_path : null,
                country: n.origin_country ? String(n.origin_country) : null,
              });
            }
          }
          if (info && Array.isArray(info.production_companies)) {
            const withLogos = info.production_companies.filter((c) => c && c.name && /^\/[\w.-]+$/.test(c.logo_path || ""));
            const withoutLogos = info.production_companies.filter((c) => c && c.name && !/^\/[\w.-]+$/.test(c.logo_path || ""));
            for (const c of [...withLogos, ...withoutLogos].slice(0, 6)) {
              addBrand(out.companies, {
                id: Number(c.id) || null,
                kind: "company",
                name: String(c.name),
                logo: /^\/[\w.-]+$/.test(c.logo_path || "") ? "https://image.tmdb.org/t/p/w300" + c.logo_path : null,
                country: c.origin_country ? String(c.origin_country) : null,
              });
            }
          }
          if (info) {
            if (Array.isArray(info.origin_country)) tmdbOriginCountries = info.origin_country.map((c) => String(c || "").trim()).filter(Boolean);
            const genres = Array.isArray(info.genres) ? info.genres : [];
            const japanese = info.original_language === "ja" || (Array.isArray(info.origin_country) && info.origin_country.includes("JP"));
            out.anime = genres.some((g) => g && Number(g.id) === 16) && japanese;
            if (type === "movie" && typeof extractMovieRelease === "function") {
              out.release = extractMovieRelease(info, out.released);
            }
          }
          if (!found || (hit && hit.id && !credits)) keep = false;
          // Prefer textless upright studio posters (>= 1000 px wide) so portrait heroes stay crisp and clean
          const heroPosters = (info && info.images && Array.isArray(info.images.posters) ? info.images.posters : [])
            .filter((p) => p && !p.iso_639_1 && /^\/[\w.-]+$/.test(p.file_path || "") && p.width >= 1000 && p.aspect_ratio > 0.6 && p.aspect_ratio < 0.72);
          if (heroPosters.length) {
            const heroScore = (p) => ((Number(p.vote_average) || 0) * (Number(p.vote_count) || 0)) / ((Number(p.vote_count) || 0) + 3) + (Number(p.width) || 0) / 1e6;
            heroPosters.sort((a, b) => heroScore(b) - heroScore(a));
            out.heroPoster = "https://image.tmdb.org/t/p/w780" + heroPosters[0].file_path;
          }
          const tmdbLogos = (info && info.images && Array.isArray(info.images.logos) ? info.images.logos : [])
            .filter((l) => l && /\.png$/i.test(l.file_path || "") && (!l.iso_639_1 || l.iso_639_1 === "en"));
          if (tmdbLogos.length) {
            tmdbLogos.sort((a, b) => (a.iso_639_1 === "en" ? 0 : 1) - (b.iso_639_1 === "en" ? 0 : 1) || (Number(b.vote_average) || 0) - (Number(a.vote_average) || 0));
            out.logo = "https://image.tmdb.org/t/p/w500" + tmdbLogos[0].file_path;
          }
          if (info) {
            if (type === "series") {
              const rows = info.content_ratings && Array.isArray(info.content_ratings.results) ? info.content_ratings.results : [];
              const cr = rows.find((r) => r && r.iso_3166_1 === "US" && String(r.rating || "").trim()) || rows.find((r) => r && String(r.rating || "").trim());
              if (cr) out.certification = String(cr.rating).trim();
            } else {
              const countries = info.release_dates && Array.isArray(info.release_dates.results) ? info.release_dates.results : [];
              const us = countries.find((c) => c && c.iso_3166_1 === "US" && Array.isArray(c.release_dates) && c.release_dates.some((d) => d && String(d.certification || "").trim()));
              for (const c of (us ? [us] : countries)) {
                const rels = Array.isArray(c && c.release_dates) ? c.release_dates : [];
                const d = rels.find((x) => x && x.type === 3 && String(x.certification || "").trim()) || rels.find((x) => x && String(x.certification || "").trim());
                if (d) { out.certification = String(d.certification).trim(); break; }
              }
            }
          }
          const cast = credits && Array.isArray(credits.cast) ? credits.cast : [];
          if (cast.length) out.cast = cast.slice(0, 18).map((c) => ({
            id: Number(c.id) || null,
            name: String(c.name || ""),
            character: c.character ? String(c.character) : null,
            photo: /^\/[\w.-]+$/.test(c.profile_path || "") ? "https://image.tmdb.org/t/p/w185" + c.profile_path : null,
          })).filter((c) => c.name);
          const crew = credits && Array.isArray(credits.crew) ? credits.crew : [];
          const dirs = crew.filter((c) => c && c.job === "Director" && c.name);
          if (dirs.length) out.directorItems = dirs.slice(0, 4).map((c) => ({
            id: Number(c.id) || null,
            name: String(c.name),
            photo: /^\/[\w.-]+$/.test(c.profile_path || "") ? "https://image.tmdb.org/t/p/w185" + c.profile_path : null,
          }));
        }
        // 2nd fallback: TheTVDB v4 (when user configured tvdbKey and any rich art/seasons/cast/network is still missing)
        const needsTvdb = !out.heroPoster || !out.logo || !out.cast.some((c) => c.photo) ||
          (type === "series" && (!Object.keys(out.seasonPosters).length || !out.networks.length)) ||
          (type === "movie" && !out.companies.length);
        if (tvdbKey && needsTvdb) {
          try {
            const sharedTvdb = typeof veraDiscovery !== "undefined" && veraDiscovery && veraDiscovery.tvdb
              && typeof veraDiscovery.tvdb.jwt === "function" && typeof veraDiscovery.tvdb.getJson === "function"
              ? veraDiscovery.tvdb
              : null;
            if (!sharedTvdb && !cacheBox.__veraTvdbAccountHook && typeof accountSession !== "undefined" && accountSession && typeof accountSession.onAccountSwitch === "function") {
              cacheBox.__veraTvdbAccountHook = true;
              accountSession.onAccountSwitch("veraAboutTvdb", () => { cacheBox.__veraTvdbJwt = null; });
            }
            const loginFallback = async () => {
              const lr = await fetch("https://api4.thetvdb.com/v4/login", {
                method: "POST",
                headers: { "Content-Type": "application/json", Accept: "application/json" },
                body: JSON.stringify({ apikey: tvdbKey }),
                signal: AbortSignal.timeout(4000),
              }).then((r) => { if (!r.ok && r.status !== 401 && r.status !== 403) shaky = true; return r.ok ? r.json() : null; })
                .catch(() => { shaky = true; return null; });
              const tok = lr && lr.data && lr.data.token ? String(lr.data.token) : null;
              if (tok) cacheBox.__veraTvdbJwt = { key: tvdbKey, token: tok, exp: Date.now() + 20 * 3600 * 1000 };
              return tok;
            };
            const tvdbGet = async (path, ms) => {
              if (sharedTvdb) {
                for (let attempt = 0; attempt < 2; attempt++) {
                  const got = await sharedTvdb.jwt();
                  if (!got || !got.token) {
                    if (!got || !got.refused) shaky = true;
                    return null;
                  }
                  const res = await sharedTvdb.getJson(path, { token: got.token, timeoutMs: ms });
                  if (res && res.status === 401 && attempt === 0) continue;
                  if (res && res.ok) return res.raw || { data: res.data };
                  if (!res || res.status !== 404) shaky = true;
                  return null;
                }
                return null;
              }
              for (let attempt = 0; attempt < 2; attempt++) {
                let jwt = cacheBox.__veraTvdbJwt && cacheBox.__veraTvdbJwt.key === tvdbKey && Date.now() < cacheBox.__veraTvdbJwt.exp ? cacheBox.__veraTvdbJwt.token : null;
                if (!jwt) jwt = await loginFallback();
                if (!jwt) return null;
                const r = await fetch("https://api4.thetvdb.com/v4/" + path, {
                  headers: { Authorization: "Bearer " + jwt, Accept: "application/json" },
                  signal: AbortSignal.timeout(ms),
                }).catch(() => null);
                if (!r) { shaky = true; return null; }
                if (r.status === 401 && attempt === 0) {
                  cacheBox.__veraTvdbJwt = null;
                  continue;
                }
                if (!r.ok) {
                  if (r.status !== 404) shaky = true;
                  return null;
                }
                return r.json().catch(() => { shaky = true; return null; });
              }
              return null;
            };
            const catForTvdb = catEarly || (catPromise ? await Promise.race([catPromise, new Promise((r) => setTimeout(() => r(null), 150))]) : null);
            const catTvdbId = catForTvdb && Number.isInteger(Number(catForTvdb.tvdbId)) && Number(catForTvdb.tvdbId) > 0 ? Number(catForTvdb.tvdbId) : null;
            const tvdbKind = type === "series" ? "series" : "movies";
            let ext = catTvdbId ? await tvdbGet(tvdbKind + "/" + catTvdbId + "/extended", 4500) : null;
            let d = ext && ext.data;
            if (!d) {
              const sr = await tvdbGet("search/remoteid/" + encodeURIComponent(id), 4000);
              const hits = Array.isArray(sr && sr.data) ? sr.data : [];
              const hit = type === "series" ? hits.find((h) => h && h.series && h.series.id) : hits.find((h) => h && h.movie && h.movie.id);
              const tvdbId = hit ? (type === "series" ? hit.series.id : hit.movie.id) : null;
              if (tvdbId && tvdbId !== catTvdbId) {
                ext = await tvdbGet(tvdbKind + "/" + tvdbId + "/extended", 4500);
                d = ext && ext.data;
              }
            }
            if (d) {
                const arts = Array.isArray(d.artworks) ? d.artworks : [];
                if (!out.heroPoster) {
                  // TVDB artwork types: 2 (series poster) / 14 (movie poster)
                  const p = arts.find((a) => a && (a.type === 2 || a.type === 14) && !a.language && safeHttps(a.image))
                    || arts.find((a) => a && (a.type === 2 || a.type === 14) && safeHttps(a.image));
                  if (p) out.heroPoster = p.image;
                  else if (safeHttps(d.image)) out.heroPoster = d.image;
                }
                if (!out.logo) {
                  // TVDB clearLogo types: 23 (series) / 25 (movie)
                  const lg = arts.find((a) => a && (a.type === 23 || a.type === 25) && (a.language === "eng" || !a.language) && safeHttps(a.image));
                  if (lg) out.logo = lg.image;
                }
                if (type === "series" && Array.isArray(d.seasons)) {
                  for (const s of d.seasons) {
                    const num = s && s.number;
                    // (aired order only, type 1: DVD or absolute order numbers its seasons differently)
                    const aired = !s || !s.type || s.type.id === 1 || s.type.type === "official";
                    if (Number.isInteger(num) && aired && !out.seasonPosters[String(num)] && safeHttps(s.image)) out.seasonPosters[String(num)] = s.image;
                  }
                }
                if (!out.cast.some((c) => c.photo) && Array.isArray(d.characters)) {
                  const tvdbCast = d.characters.filter((c) => c && c.personName && (c.peopleType === "Actor" || !c.peopleType)).slice(0, 18).map((c) => ({
                    id: null,
                    name: String(c.personName),
                    character: c.name ? String(c.name) : null,
                    photo: safeHttps(c.personImgURL) || safeHttps(c.image),
                  }));
                  if (tvdbCast.length) out.cast = tvdbCast;
                }
                if (type === "series" && !out.networks.length) {
                  for (const n of [d.originalNetwork, d.latestNetwork].filter(Boolean)) {
                    if (n.name) addBrand(out.networks, { id: null, kind: "network", name: String(n.name), logo: null, country: n.country || null });
                  }
                }
                if (!out.companies.length && Array.isArray(d.companies)) {
                  for (const c of d.companies.filter((x) => x && x.name).slice(0, 4)) {
                    addBrand(out.companies, { id: null, kind: "company", name: String(c.name), logo: null, country: c.country || null });
                  }
                }
                if (!out.certification && Array.isArray(d.contentRatings)) {
                  const cr = d.contentRatings.find((r) => r && r.country === "usa" && r.name) || d.contentRatings.find((r) => r && r.name);
                  if (cr) out.certification = String(cr.name).trim();
                }
            }
          } catch (_) { shaky = true; /* TVDB fallback is best-effort */ }
        }
        // 3rd fallback (app runtime only): TVMaze (free, no key) for series season posters, cast photos & network
        if (typeof window !== "undefined" && type === "series" && (!Object.keys(out.seasonPosters).length || !out.cast.some((c) => c.photo) || !out.networks.length)) {
          const show = await get("https://api.tvmaze.com/lookup/shows?imdb=" + encodeURIComponent(id), null, 3500);
          if (show && show.id) {
            const net = (show.network && show.network.name) || (show.webChannel && show.webChannel.name);
            if (net && !out.networks.length) addBrand(out.networks, { id: null, kind: "network", name: String(net), logo: null, country: (show.network && show.network.country && show.network.country.code) || null });
            const [mzSeasons, mzCast] = await Promise.all([
              !Object.keys(out.seasonPosters).length ? get("https://api.tvmaze.com/shows/" + show.id + "/seasons", null, 3500) : null,
              !out.cast.some((c) => c.photo) ? get("https://api.tvmaze.com/shows/" + show.id + "/cast", null, 3500) : null,
            ]);
            if (Array.isArray(mzSeasons)) {
              for (const s of mzSeasons) {
                const img = safeHttps(s && s.image && (s.image.original || s.image.medium));
                if (s && Number.isInteger(s.number) && img && !out.seasonPosters[String(s.number)]) out.seasonPosters[String(s.number)] = img;
              }
            }
            if (Array.isArray(mzCast) && mzCast.length) {
              const seen = new Set();
              const mapped = [];
              for (const c of mzCast) {
                const name = c && c.person && c.person.name ? String(c.person.name) : "";
                if (!name || seen.has(name.toLowerCase())) continue;
                seen.add(name.toLowerCase());
                mapped.push({
                  id: null,
                  name,
                  character: c.character && c.character.name ? String(c.character.name) : null,
                  photo: safeHttps(c.person && c.person.image && (c.person.image.medium || c.person.image.original)),
                });
                if (mapped.length >= 18) break;
              }
              if (mapped.length) out.cast = mapped;
            }
          }
        }
        // Fill any still-missing metadata from Vera Catalog `/v1/title/:id` without overriding TMDB/TVDB/TVMaze rich data.
        const catTimed = Symbol("catTimed");
        const catIntel = catEarly || (catPromise ? await Promise.race([
          catPromise,
          new Promise((resolve) => setTimeout(() => resolve(catTimed), 350)),
        ]) : null);
        const catResolved = catIntel === catTimed ? null : catIntel;
        if (!tmdbAnswered && catPromise && (catFailed || catIntel === catTimed)) shaky = true;
        if (catResolved) {
          if (!out.tmdbScore && catResolved.scores && catResolved.scores.tmdb && Number(catResolved.scores.tmdb.v) >= 10 && Number(catResolved.scores.tmdb.r) > 0) {
            out.tmdbScore = (Math.round(Number(catResolved.scores.tmdb.r) * 10) / 10).toFixed(1);
          }
          if (!out.certification && typeof catResolved.cert === "string" && catResolved.cert.trim()) out.certification = catResolved.cert.trim();
          if (!out.status && typeof catResolved.status === "string" && catResolved.status.trim()) out.status = catResolved.status.trim();
          if (!out.released && typeof catResolved.releaseDate === "string" && catResolved.releaseDate.trim()) out.released = catResolved.releaseDate.trim();
          if (!out.country && typeof catResolved.country === "string" && catResolved.country.trim()) out.country = catResolved.country.trim();
          if (!tmdbAnswered && !out.anime && catResolved.isAnime) out.anime = true;
          if (type === "series" && !out.networks.length && typeof catResolved.net === "string" && catResolved.net.trim()) {
            addBrand(out.networks, { id: Number(catResolved.netId) || null, kind: "network", name: catResolved.net.trim(), logo: null, country: null });
          }
          const needCatCompanies = !out.companies.length;
          const needCatNetworks = type === "series" && !out.networks.length;
          const needCatDirs = !out.directorItems.length;
          if (Array.isArray(catResolved.people)) {
            const catDirs = [];
            for (const p of catResolved.people) {
              if (!p || !p.name) continue;
              const numId = Number(String(p.id || "").split(":")[1]) || null;
              if (p.role === "company" && needCatCompanies && out.companies.length < 6) {
                addBrand(out.companies, { id: numId, kind: "company", name: String(p.name).trim(), logo: null, country: null });
              } else if (p.role === "network" && needCatNetworks) {
                addBrand(out.networks, { id: numId, kind: "network", name: String(p.name).trim(), logo: null, country: null });
              } else if (p.role === "director" && needCatDirs && catDirs.length < 4) {
                catDirs.push({ id: numId, name: String(p.name).trim(), photo: null });
              }
            }
            if (needCatDirs && catDirs.length) out.directorItems = catDirs;
          }
          if (type === "series" && !out.creators.length && Array.isArray(catResolved.creators)) {
            out.creators = catResolved.creators.map((c) => String(c || "").trim()).filter(Boolean).slice(0, 8);
          }
          if (type === "movie" && !out.release && (catResolved.releaseDate || catResolved.digitalDate || catResolved.theatricalConfirmed)) {
            const fallbackRel = typeof extractMovieRelease === "function" ? extractMovieRelease(null, out.released || null) : null;
            out.release = {
              status: catResolved.status || null,
              theatricalDate: catResolved.releaseDate || (fallbackRel && fallbackRel.theatricalDate) || null,
              onlineDate: catResolved.digitalDate || null,
              theatricalConfirmed: !!catResolved.theatricalConfirmed,
            };
          }
        }
        // AniList's main studio first for anime: TMDB lists the production committee's members first
        if (out.anime && out.companies.length > 1) {
          const name = (m && m.name) || "";
          const ani = name ? await get("https://graphql.anilist.co", {
            method: "POST",
            headers: { "Content-Type": "application/json", Accept: "application/json" },
            body: JSON.stringify({ query: "query($q:String){Media(search:$q,type:ANIME,isAdult:false){studios(isMain:true){nodes{name}}}}", variables: { q: name } }),
          }, 3500) : null;
          const nodes = ani && ani.data && ani.data.Media && ani.data.Media.studios && Array.isArray(ani.data.Media.studios.nodes) ? ani.data.Media.studios.nodes : [];
          // (names compared without case, punctuation, "Studio" or company suffixes: "Studio Pierrot" is TMDB's "Pierrot")
          const bare = (v) => String(v || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()
            .replace(/^studio\s+|\s+studios?$/g, "").replace(/\s+(inc|co|ltd|llc|corp|corporation|company)\b.*$/g, "").replace(/\s+/g, "");
          const main = nodes.map((n) => bare(n && n.name)).filter((v) => v.length >= 2);
          const at = out.companies.findIndex((c) => main.includes(bare(c.name)));
          if (at > 0) out.companies.unshift(out.companies.splice(at, 1)[0]);
        }
        if (typeof dedupeBrands === "function") {
          const origins = tmdbOriginCountries.length ? tmdbOriginCountries : (out.country ? String(out.country).split(/,\s*/) : []);
          out.networks = dedupeBrands(out.networks, { originCountries: origins, kind: "network" });
          out.companies = dedupeBrands(out.companies, { originCountries: origins, kind: "company" });
        }
        if (type === "movie" && !out.release && out.released && typeof extractMovieRelease === "function") {
          out.release = extractMovieRelease(null, out.released);
        }
        if (keep && !shaky) writeCached(key, out);
        else if (keep) {
          short.set(key, { exp: Date.now() + 30 * 60000, out });
          if (short.size > 64) short.delete(short.keys().next().value);
        }
        return out;
      },
