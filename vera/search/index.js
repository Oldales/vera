  // Section 22: phone browsing. No credentials leave the plugin bridge.
  const veraSearch = {
    defaults() {
      return {
        type: "movie",
        genres: {},
        sort: "popular",
        // (the order turned around: least popular, oldest, lowest rated, Z to A first)
        reverse: false,
        // every decade from one end to the other (1900: "Older", before 1930)
        decades: [],
        rating: 0,
        length: "any",
        languages: [],
        hideWatched: true,
        unreleased: false,
        person: null,
        catalog: null,
        company: null,
        network: null,
      };
    },
    // The viewer's 18+ opt-in (same key as host.viewer.allowAdult). Kids profiles and age caps always say no.
    allowAdult() {
      const kidsAge = typeof restrict !== "undefined" && restrict && typeof restrict.kidsAge === "function" ? (Number(restrict.kidsAge()) || 0) : 0;
      const cur = typeof viewers !== "undefined" && viewers && typeof viewers.current === "function" ? viewers.current() : null;
      const maxAge = cur && typeof cur.maxAge !== "boolean" ? Number(cur.maxAge) : 0;
      if (kidsAge > 0 || (cur && (cur.kids || (Number.isFinite(maxAge) && maxAge > 0)))) return false;
      const key = typeof viewers !== "undefined" && viewers && typeof viewers.key === "function" ? viewers.key("adultContent") : null;
      return !!(key && typeof store !== "undefined" && store && typeof store.get === "function" && store.get(key, false) === true);
    },
    prefs(value) {
      const key = viewers.key("searchFilters");
      if (value) store.set(key, { ...this.defaults(), ...value });
      return { ...this.defaults(), ...(store.get(key, null) || {}) };
    },
    viewerKidsAge() {
      const cur = typeof viewers !== "undefined" && viewers && typeof viewers.current === "function" ? viewers.current() : null;
      const fromRestrict = typeof restrict !== "undefined" && restrict && typeof restrict.kidsAge === "function" ? (Number(restrict.kidsAge()) || 0) : 0;
      if (typeof viewerKidsAge === "function") return viewerKidsAge(cur, fromRestrict);
      const k = cur && typeof cur.kids !== "boolean" ? Number(cur.kids) : 0;
      const m = cur && typeof cur.maxAge !== "boolean" ? Number(cur.maxAge) : 0;
      const caps = [fromRestrict, Number.isFinite(k) && k > 0 ? k : 0, Number.isFinite(m) && m > 0 ? m : 0].filter((n) => n > 0);
      return caps.length ? Math.min(...caps) : 0;
    },
    isKidsViewer() {
      const cur = typeof viewers !== "undefined" && viewers && typeof viewers.current === "function" ? viewers.current() : null;
      const fromRestrict = typeof restrict !== "undefined" && restrict && typeof restrict.kidsAge === "function" ? (Number(restrict.kidsAge()) || 0) : 0;
      if (typeof viewerIsRestricted === "function") return viewerIsRestricted(cur, fromRestrict);
      return !!(cur && cur.kids) || this.viewerKidsAge() > 0;
    },
    isAdultItem(row) {
      if (typeof isAdultMetaRow === "function") return isAdultMetaRow(row);
      if (!row || typeof row !== "object") return false;
      if (row.adult === true || row.isAdult === true) return true;
      if (row.behaviorHints && typeof row.behaviorHints === "object" && row.behaviorHints.adult === true) return true;
      if ([row.genres, row.genre].flat().some((g) => /^(?:adult|hentai|porn|porno|pornography|pornographic|xxx|nsfw)$/i.test(String(g?.name || g || "").trim()))) return true;
      return /^(?:xxx|rx)$/i.test(String(row.certification || row.rated || "").trim());
    },
    audienceTag() {
      const isKids = this.isKidsViewer();
      const kidsAge = this.viewerKidsAge();
      const allowAdult = !isKids && kidsAge <= 0 && this.allowAdult();
      return `${isKids ? 1 : 0}:${kidsAge}:${allowAdult ? 1 : 0}`;
    },
    invalidateAudienceCaches(viewerId = null) {
      const prefix = viewerId ? `${viewerId}:` : null;
      for (const map of [this.allPaging, this.catalogPaging]) {
        if (!map) continue;
        if (!prefix) map.clear();
        else for (const k of [...map.keys()]) if (k.startsWith(prefix)) map.delete(k);
      }
      if (this.browseSources) {
        if (!viewerId) this.browseSources.clear();
        else {
          const head = JSON.stringify([viewerId]).slice(0, -1) + ",";
          for (const k of [...this.browseSources.keys()]) if (k.startsWith(head)) this.browseSources.delete(k);
        }
      }
      if (this.personCreditsCache) this.personCreditsCache.clear();
      if (this.session && (!this.session.active || !this.session.active())) this.session.cancelled = true;
    },
    async get(path, params = {}) {
      const token = apiKey("tmdbKey");
      if (!token) throw new Error("Add a TMDB key in Vera settings");
      // Genre lists are public and slow-changing. Coalesce identical lookups and
      // retain successes for an hour; a failed request never becomes a cached failure.
      if (/^genre\/(movie|tv)\/list$/.test(path) && Object.keys(params).length === 0) {
        const cache = this.genreCache || (this.genreCache = new Map());
        const key = token + "|" + path, now = Date.now(), hit = cache.get(key);
        if (hit && now - hit.at < 3600000) return hit.promise.then(v => JSON.parse(JSON.stringify(v)));
        const record = { at: now };
        record.promise = this.tmdbFetch(token, path, params).then(value => {
          if (!Array.isArray(value?.genres)) throw new Error("TMDB returned an invalid genre list.");
          return value;
        }).catch(error => { if (cache.get(key) === record) cache.delete(key); throw error; });
        cache.set(key, record);
        while (cache.size > 4) cache.delete(cache.keys().next().value);
        return record.promise.then(v => JSON.parse(JSON.stringify(v)));
      }
      return this.tmdbFetch(token, path, params);
    },
    async tmdbFetch(token, path, params) {
      const u = new URL("https://api.themoviedb.org/3/" + path);
      Object.entries(params).forEach(([k, v]) => {
        if (v !== undefined && v !== "") u.searchParams.set(k, String(v));
      });
      const headers = {};
      if (token.includes(".")) headers.Authorization = "Bearer " + token;
      else u.searchParams.set("api_key", token);
      // Never include the request URL or upstream error body in an error (both can carry a key).
      let r;
      try {
        r = await fetch(u.toString(), {
          headers,
          signal: AbortSignal.timeout(12000),
        });
      } catch (_) {
        throw new Error("TMDB could not be reached. Try again.");
      }
      if (!r.ok) throw new Error("TMDB request failed (" + r.status + ")");
      return r.json().catch(() => { throw new Error("TMDB returned an invalid response"); });
    },
    media(f) {
      return f.type === "movie" ? "movie" : "tv";
    },
    // All (films and series together) asks TMDB for both; its genres are the films' list, and on the series
    // side each is the series genre holding it (Action in Action & Adventure). null: series have none like it.
    TV_GENRE: { 28: 10759, 12: 10759, 878: 10765, 14: 10765, 10752: 10768, 16: 16, 35: 35, 80: 80, 99: 99, 18: 18, 10751: 10751, 9648: 9648, 37: 37 },
    // The filters for one side of All: [films, series], the series side null when a genre it must have
    // isn't one series have (only Horror: no series)
    sides(f) {
      const hasNetwork = Number(f.network) > 0 && !(Number(f.company) > 0);
      const films = hasNetwork ? null : { ...f, type: "movie" };
      const genres = {};
      for (const [k, v] of Object.entries(f.genres || {})) {
        const tv = this.TV_GENRE[k];
        // (two film genres in one series genre, one required and one ruled out: Adventure only, not Action,
        // asks series for Action & Adventure; the required one wins)
        if (tv) genres[tv] = genres[tv] === 1 ? 1 : v;
        else if (v === 1) return [films, null];
      }
      const any = Array.isArray(f.anyGenres) ? [...new Set(f.anyGenres.map((g) => this.TV_GENRE[g]).filter(Boolean))] : f.anyGenres;
      if (Array.isArray(f.anyGenres) && f.anyGenres.length && (!any || !any.length)) return [films, null];
      return [films, { ...f, type: "series", genres, anyGenres: any, length: "any" }];
    },
    async config(type = "movie", includeGenres = true) {
      const startedOn = this.allowAdult();
      const ctx = await core().getState("ctx");
      const sources = [];
      for (const a of ctx?.profile?.addons || [])
        for (const c of a.manifest?.catalogs || []) {
          // (Anime is in Series, as Search has it; "*": every catalog, for a Home row's own, whatever its type)
          const kind = c.type === "anime" ? "series" : c.type;
          if (type !== "*" && (type === "all" ? kind !== "movie" && kind !== "series" : kind !== (type === "movie" ? "movie" : "series"))) continue;
          if ((c.extra || []).some((e) => e.isRequired && e.name !== "genre"))
            continue;
          sources.push({
            ...(this.isAdultItem(a.manifest) || this.isAdultItem(c) ? { adult: true } : {}),
            key: a.transportUrl + "|" + c.type + "|" + c.id,
            name: c.name || c.id,
            addon: a.manifest.name,
            official: a.manifest.id === "com.linvo.cinemeta",
            paging: (c.extra || []).some((e) => e.name === "skip"),
            acceptsGenre: (c.extra || []).some((e) => e.name === "genre"),
            needsGenre: (c.extra || []).some((e) => e.name === "genre" && e.isRequired),
            genres:
              (c.extra || []).find((e) => e.name === "genre")?.options || [],
          });
        }
      // (a TMDB key that doesn't answer, expired or TMDB down: the installed catalogs still browse, as
      // without a key)
      const tmdbGenres = !!apiKey("tmdbKey") && includeGenres
        ? await this.get("genre/" + (type === "movie" || type === "all" ? "movie" : "tv") + "/list")
            .then((r) => (Array.isArray(r?.genres) ? r.genres.filter((g) => type !== "anime" || g.id !== 16) : null))
            .catch(() => null)
        : null;
      if (includeGenres && apiKey("tmdbKey")) this.tmdbFailedAt = tmdbGenres ? 0 : Date.now();
      const tmdb = !!apiKey("tmdbKey") && (!includeGenres || !!tmdbGenres);
      const allowAdult = startedOn && this.allowAdult();
      const catalogs = sources.filter((c) => allowAdult || !c.adult);
      const keepGenre = (g) => allowAdult || !this.isAdultItem({ genres: [g] });
      for (const c of catalogs) c.genres = Array.isArray(c.genres) ? c.genres.filter(keepGenre) : [];
      const genres = tmdbGenres?.filter(keepGenre) || [
            ...new Set(
              catalogs.filter((c) => c.official).flatMap((c) => c.genres),
            ),
          ].map((name) => ({ id: name, name }));
      // (keyed: whether a TMDB key is set at all, so a phone can tell a missing key from TMDB failing a moment)
      return { tmdb, keyed: !!apiKey("tmdbKey"), genres, catalogs: catalogs.filter((c) => !c.needsGenre || c.genres.length), prefs: this.prefs() };
    },
    // Talk (10767), News (10763) and Soap (10766) fill TMDB's series lists; hidden by default (REV 174).
    TV_NOISE_GENRES: ["10767", "10763", "10766"],
    tvNoiseHidden(f) {
      if (!f || f.person || Number(f.network) > 0 || Number(f.company) > 0
        || (Array.isArray(f.networks) && f.networks.length) || (Array.isArray(f.companies) && f.companies.length)) return [];
      const asked = new Set([
        ...Object.keys(f.genres || {}).filter((k) => f.genres[k] === 1),
        ...(Array.isArray(f.anyGenres) ? f.anyGenres.map(String) : []),
      ]);
      return this.TV_NOISE_GENRES.filter((g) => !asked.has(g));
    },
    params(f, page) {
      const movie = f.type === "movie",
        date = movie ? "primary_release_date" : "first_air_date";
      const by =
        {
          popular: "popularity.desc",
          // (Browse's Most watched: all-time vote count, REV 175)
          votes: "vote_count.desc",
          newest: date + ".desc",
          rated: "vote_average.desc",
          az: movie ? "title.asc" : "name.asc",
        }[f.sort] || "popularity.desc";
      const p = {
        page,
        // (turned around: the other way, as the viewer tapped the order again)
        sort_by: f.reverse ? by.replace(/\.(asc|desc)$/, (_, d) => (d === "asc" ? ".desc" : ".asc")) : by,
        include_adult: this.allowAdult(),
      };
      const isKids = this.isKidsViewer();
      const kidsBannedList = movie ? ["27", "53", "80", "10752", "10749"] : ["10768", "80"];
      const kidsBanned = isKids ? new Set(kidsBannedList) : null;
      const inc = Object.keys(f.genres || {}).filter((k) => f.genres[k] === 1 && (!kidsBanned || !kidsBanned.has(String(k)))),
        exc = [
          ...Object.keys(f.genres || {}).filter((k) => f.genres[k] === -1),
          ...(Array.isArray(f.excludeGenres) ? f.excludeGenres.map(String) : []),
          ...(isKids ? kidsBannedList : []),
        ];
      if (f.type === "anime") inc.push("16");
      // (series: Talk, News and Soap stay out unless the viewer asked for one, or browses a network, studio or person)
      if (!movie) exc.push(...this.tvNoiseHidden(f));
      p.with_genres = [...new Set(inc)].join(",");
      // (Search's Adrenaline: any of these, e.g. Action or Thriller, when nothing is required; Thriller stripped for kids)
      if (Array.isArray(f.anyGenres) && f.anyGenres.length && !inc.length) {
        const cleanedAny = kidsBanned ? f.anyGenres.filter((g) => !kidsBanned.has(String(g))) : f.anyGenres;
        if (cleanedAny.length) p.with_genres = cleanedAny.join("|");
      }
      p.without_genres = [...new Set(exc)].join(",");
      if (!f.unreleased) p[date + ".lte"] = new Date().toISOString().slice(0, 10);
      if (f.decades?.length) {
        // (Older: no start; it ends with 1929)
        const from = Math.min(...f.decades.map(Number));
        if (from > 1900) p[date + ".gte"] = from + "-01-01";
        const end =
          Math.max(...f.decades.map((d) => (+d === 1900 ? 1929 : +d + 9))) +
          "-12-31";
        if (!p[date + ".lte"] || end < p[date + ".lte"]) p[date + ".lte"] = end;
      }
      // (Hidden gems keep their age floor even with Include unreleased on)
      if (Number(f.minAgeDays) > 0 && (!f.unreleased || f.gems)) {
        const latest = new Date(Date.now() - Number(f.minAgeDays) * 86400000).toISOString().slice(0, 10);
        if (!p[date + ".lte"] || latest < p[date + ".lte"]) p[date + ".lte"] = latest;
      }
      if (f.rating > 0) {
        p["vote_average.gte"] = f.rating;
        p["vote_count.gte"] = movie ? 50 : 20;
      }
      // (newest, and New releases on any order: a few votes, so empty placeholder listings don't fill the top)
      if (f.sort === "newest" || (f.fresh && Number(f.recentDays) > 0)) p["vote_count.gte"] = Math.max(Number(p["vote_count.gte"]) || 0, movie ? 20 : 10);
      // (top rated: enough votes that a few fans can't put a title there)
      if (f.sort === "rated") p["vote_count.gte"] = movie ? 500 : 150;
      // Search's New releases (REV 175, f.fresh): films that came to streaming or disc in the window (TMDB's
      // digital and physical release dates, whatever the cinema date), series with an episode aired in it.
      // Without fresh (a mood's recentDays): first out in the window, as before.
      if (Number(f.recentDays) > 0) {
        const since = new Date(Date.now() - Number(f.recentDays) * 86400000).toISOString().slice(0, 10);
        const today = new Date().toISOString().slice(0, 10);
        if (f.fresh && movie) {
          p.with_release_type = "4|5";
          p["release_date.gte"] = since;
          p["release_date.lte"] = today;
        } else if (f.fresh) {
          p["air_date.gte"] = since;
          p["air_date.lte"] = today;
        } else p[date + ".gte"] = since;
      }
      // Search's "Hidden gems": well rated, but by fewer people (maxVotes precedence: never exceed maxVotes!)
      if (Number(f.maxVotes) > 0) {
        const maxV = Number(f.maxVotes);
        p["vote_count.lte"] = maxV;
        p["vote_count.gte"] = Math.min(maxV, 50);
      }
      if (movie && f.length !== "any") {
        if (f.length === "short") p["with_runtime.lte"] = 89;
        if (f.length === "medium") {
          p["with_runtime.gte"] = 90;
          p["with_runtime.lte"] = 150;
        }
        if (f.length === "long") p["with_runtime.gte"] = 151;
      } else if (!movie && f.length === "short") {
        p["with_runtime.lte"] = 35;
      }
      if (f.type === "anime") p.with_original_language = "ja";
      else if (f.languages?.length && !f.languages.includes("other"))
        p.with_original_language = f.languages.join("|");
      if (f.person?.id) p.with_people = f.person.id;
      if (Array.isArray(f.keywords) && f.keywords.length) p.with_keywords = f.keywords.join("|");
      if (Array.isArray(f.excludeKeywords) && f.excludeKeywords.length) p.without_keywords = f.excludeKeywords.join(",");
      if (Array.isArray(f.companies) && f.companies.length) p.with_companies = f.companies.join("|");
      else if (Number(f.company) > 0) p.with_companies = String(Number(f.company));
      if (!movie && Array.isArray(f.networks) && f.networks.length) p.with_networks = f.networks.join("|");
      else if (!movie && Number(f.network) > 0) p.with_networks = String(Number(f.network));
      return p;
    },
    // Two-tier TMDB discovery for custom moods: tries with_keywords on page 1 first, and if fewer than 15 raw
    // candidates return, retries once without with_keywords (keeping genres/languages/decades) so niche keywords
    // never produce an empty grid.
    async discoverWithFallback(side, page) {
      const media = this.media(side);
      const r = await this.get("discover/" + media, this.params(side, page));
      if (page === 1 && Array.isArray(side.keywords) && side.keywords.length && ((r && r.results) || []).length < 15) {
        const broad = await this.get("discover/" + media, this.params({ ...side, keywords: [] }, 1)).catch(() => null);
        if (broad && Array.isArray(broad.results) && broad.results.length) {
          const seen = new Set();
          const merged = [];
          for (const x of [...((r && r.results) || []), ...broad.results]) {
            if (!x || !x.id || seen.has(x.id)) continue;
            seen.add(x.id);
            merged.push(x);
          }
          return {
            results: merged,
            total_results: Math.max(Number(r && r.total_results) || 0, Number(broad.total_results) || 0),
            total_pages: Math.max(Number(r && r.total_pages) || 0, Number(broad.total_pages) || 0),
            usedFallback: true,
          };
        }
      }
      return r;
    },
    accepts(r, f) {
      const year = Number((r.release_date || r.first_air_date || "").slice(0, 4));
      if (
        f.decades?.length &&
        !f.decades.some((d) =>
          +d === 1900 ? year < 1930 : year >= +d && year <= +d + 9,
        )
      )
        return false;
      if (
        f.languages?.length &&
        !f.languages.includes(r.original_language) &&
        !(
          f.languages.includes("other") &&
          !["en", "ja", "ko"].includes(r.original_language)
        )
      )
        return false;
      return true;
    },
    RESOLVERS: 8, // (id lookups at once: a More Like This row asks up to 38)
    resolverActive: 0,
    resolverQueue: [],
    resolverPending: new Map(),
    imdb(media, id, valid = () => true) {
      const key = media + ":" + id;
      const existing = this.resolverPending.get(key);
      if (existing) {
        existing.valid.push(valid);
        return existing.promise;
      }
      const entry = { key, media, id, valid: [valid] };
      entry.promise = new Promise((resolve, reject) => Object.assign(entry, { resolve, reject }));
      this.resolverPending.set(key, entry);
      this.resolverQueue.push(entry);
      this.pumpResolvers();
      return entry.promise;
    },
    pumpResolvers() {
      while (this.resolverActive < this.RESOLVERS && this.resolverQueue.length) {
        const e = this.resolverQueue.shift();
        if (!e.valid.some((valid) => valid())) {
          this.resolverPending.delete(e.key);
          e.resolve(null);
          continue;
        }
        this.resolverActive++;
        this.resolveImdb(e.media, e.id).then(e.resolve, e.reject).finally(() => {
          this.resolverPending.delete(e.key);
          this.resolverActive--;
          this.pumpResolvers();
        });
      }
    },
    imdbMem: null,
    imdbSaveTimer: null,
    fyImdbRaw: null,
    fyImdbMap: null,
    seedImdb(media, id, imdbId) {
      if (!imdbId || !/^tt\d+$/.test(imdbId)) return;
      if (!this.imdbMem) this.imdbMem = { ...(store.get("searchImdb", null) || {}) };
      const key = media + ":" + id;
      if (this.imdbMem[key] === imdbId) return;
      this.imdbMem[key] = imdbId;
    },
    flushImdbCache() {
      if (this.imdbSaveTimer) { clearTimeout(this.imdbSaveTimer); this.imdbSaveTimer = null; }
      if (!this.imdbMem) return;
      // Merge with current store so entries restored from disk after cold boot are never overwritten
      const merged = { ...(store.get("searchImdb", null) || {}), ...this.imdbMem };
      const keys = Object.keys(merged);
      keys.slice(0, Math.max(0, keys.length - 5000)).forEach((k) => delete merged[k]);
      this.imdbMem = merged;
      store.set("searchImdb", { ...merged });
    },
    readForYouImdb(media, id) {
      try {
        const raw = localStorage.getItem("vera.forYouTmdb");
        if (!raw) return null;
        if (raw !== this.fyImdbRaw) {
          const parsed = JSON.parse(raw);
          this.fyImdbRaw = raw;
          this.fyImdbMap = parsed && parsed.imdb && typeof parsed.imdb === "object" ? parsed.imdb : null;
        }
        const hit = this.fyImdbMap && this.fyImdbMap[media + "/" + id];
        return /^tt\d+$/.test(hit || "") ? hit : null;
      } catch (_) {
        return null;
      }
    },
    async resolveImdb(media, id) {
      if (!this.imdbMem) this.imdbMem = { ...(store.get("searchImdb", null) || {}) };
      const key = media + ":" + id;
      if (this.imdbMem[key]) return this.imdbMem[key];
      const disk = store.get("searchImdb", null);
      if (disk && disk[key]) {
        this.imdbMem[key] = disk[key];
        return disk[key];
      }
      const fyHit = this.readForYouImdb(media, id);
      if (fyHit) {
        this.imdbMem[key] = fyHit;
        return fyHit;
      }
      const r = await this.get(media + "/" + id + "/external_ids");
      const imdb = /^tt\d+$/.test(r.imdb_id || "") ? r.imdb_id : null;
      if (imdb) {
        this.imdbMem[key] = imdb;
        if (typeof setTimeout === "function") {
          if (!this.imdbSaveTimer) this.imdbSaveTimer = setTimeout(() => this.flushImdbCache(), 250);
        } else {
          this.flushImdbCache();
        }
      }
      return imdb;
    },
    posters: new Map(),
    PLACEHOLDER: /missing|placeholder|no[-_]?(poster|image|img|art)|default[-_]?poster/i,
    POSTER_BUDGET: 6000,
    async poster(type, id, failed) { return veraSearchTmdb.poster.call(this, type, id, failed); },
    async nextPoster(s, kind, id, startedOn) { return veraSearchTmdb.nextPoster.call(this, s, kind, id, startedOn); },
    findCache: new Map(),
    langCache: new Map(),
    tmdbFind(id) {
      if (!this.findCache.has(id)) {
        const p = this.get("find/" + id, { external_source: "imdb_id" }).then((res) => {
          try {
            const mv = res && Array.isArray(res.movie_results) ? res.movie_results[0] : null;
            if (mv && mv.release_date && /^tt\d+$/.test(String(id || ""))) this.rememberFilmYear(id, mv.release_date);
          } catch (_) { /* best-effort year cache */ }
          return res;
        });
        this.findCache.set(id, p);
        p.catch(() => this.findCache.delete(id));
        if (this.findCache.size > 3000) this.findCache.delete(this.findCache.keys().next().value);
      }
      return this.findCache.get(id);
    },
    // Localized episode aliases & TMDB season-alignment checks live in vera/picker/aliases.js.
    _epAliases() {
      if (!this._epAliasesInst) {
        if (typeof createEpisodeAliases !== "function") throw new Error("vera/picker/aliases.js not loaded");
        this._epAliasesInst = createEpisodeAliases({
          tmdbGet: (path, params) => this.get(path, params),
          tmdbFind: (id) => this.tmdbFind(id),
          findCache: this.findCache,
          hasTmdbKey: () => typeof apiKey === "function" && !!apiKey("tmdbKey"),
          catalogFilmYear: (id) => (typeof veraCatalog !== "undefined" && veraCatalog && typeof veraCatalog.fetchFilmYear === "function"
            ? veraCatalog.fetchFilmYear(id) : Promise.resolve(0)),
          catalogTitleIdentity: (media, id) => (typeof veraCatalog !== "undefined" && veraCatalog && typeof veraCatalog.fetchTitleIdentity === "function"
            ? veraCatalog.fetchTitleIdentity(media, id) : Promise.resolve(null)),
        });
      }
      return this._epAliasesInst;
    },
    get EP_ALIAS_STORE() { return this._epAliases().EP_ALIAS_STORE; },
    get EP_ALIAS_MAX() { return this._epAliases().EP_ALIAS_MAX; },
    get EP_ALIAS_TTL() { return this._epAliases().EP_ALIAS_TTL; },
    get EP_ALIAS_MISS_TTL() { return this._epAliases().EP_ALIAS_MISS_TTL; },
    get EP_ALIAS_MEM_MAX() { return this._epAliases().EP_ALIAS_MEM_MAX; },
    get ALIAS_FAIL_TTL() { return this._epAliases().ALIAS_FAIL_TTL; },
    get ALIAS_FAIL_MAX() { return this._epAliases().ALIAS_FAIL_MAX; },
    get EP_ALIAS_LOCALES() { return this._epAliases().EP_ALIAS_LOCALES; },
    get aliasCache() { return this._epAliases().aliasCache; },
    get aliasPending() { return this._epAliases().aliasPending; },
    get showTranslationsCache() { return this._epAliases().showTranslationsCache; },
    get aliasFail() { return this._epAliases().aliasFail; },
    get aliasGen() { return this._epAliases().aliasGen; },
    set aliasGen(v) { this._epAliases().aliasGen = v; },
    get alignStats() { return this._epAliases().alignStats; },
    set alignStats(v) { this._epAliases().alignStats = v; },
    detectStreamAliasLangs(entries) { return this._epAliases().detectStreamAliasLangs(entries); },
    cachedEpisodeAliases(imdbId, season, metaVideos = null) { return this._epAliases().cachedEpisodeAliases(imdbId, season, metaVideos); },
    cachedFilmYear(imdbId) { return this._epAliases().cachedFilmYear(imdbId); },
    rememberFilmYear(imdbId, rawYear) { return this._epAliases().rememberFilmYear(imdbId, rawYear); },
    rememberFilmYears(pairs) { return this._epAliases().rememberFilmYears(pairs); },
    warmFilmYear(imdbId) { return this._epAliases().warmFilmYear(imdbId); },
    cachedTitleIdentity(imdbId) { return this._epAliases().cachedTitleIdentity(imdbId); },
    rememberTitleIdentity(imdbId, raw, opts) { return this._epAliases().rememberTitleIdentity(imdbId, raw, opts); },
    warmTitleIdentity(imdbId, media) { return this._epAliases().warmTitleIdentity(imdbId, media); },
    trimEpisodeAliases() { return this._epAliases().trimEpisodeAliases(); },
    clearEpisodeAliases() { return this._epAliases().clearEpisodeAliases(); },
    warmEpisodeAliases(imdbId, season, languages = [], metaVideos = null) { return this._epAliases().warmEpisodeAliases(imdbId, season, languages, metaVideos); },
    _seasonAligned(metaVideos, tmdbEpisodes, englishEpisodes) { return this._epAliases()._seasonAligned(metaVideos, tmdbEpisodes, englishEpisodes); },
    _seasonAlignedBy(metaVideos, tmdbEpisodes, englishEpisodes, st) { return this._epAliases()._seasonAlignedBy(metaVideos, tmdbEpisodes, englishEpisodes, st); },
    _seasonMetaSig(metaVideos, season) { return this._epAliases()._seasonMetaSig(metaVideos, season); },
    _readAliasStore() { return this._epAliases()._readAliasStore(); },
    _writeAliasStore(store) { return this._epAliases()._writeAliasStore(store); },
    _aliasEntry(raw) { return this._epAliases()._aliasEntry(raw); },
    _aliasRemember(key, entry) { return this._epAliases()._aliasRemember(key, entry); },
    _aliasLatest(key) { return this._epAliases()._aliasLatest(key); },
    _showTranslations(tmdbId) { return this._epAliases()._showTranslations(tmdbId); },
    _tmdbSeason(tmdbId, season, language) { return this._epAliases()._tmdbSeason(tmdbId, season, language); },
    _aliasTrace(key, info) { return this._epAliases()._aliasTrace(key, info); },
    _aliasBackedOff(k) { return this._epAliases()._aliasBackedOff(k); },
    _aliasBackoff(k) { return this._epAliases()._aliasBackoff(k); },
    cachedLanguage(id, type) { return veraSearchTmdb.cachedLanguage.call(this, id, type); },
    async warmLanguage(id, type) { return veraSearchTmdb.warmLanguage.call(this, id, type); },
    found(r, kind) { return veraSearchTmdb.found.call(this, r, kind); },
    async marks(ids) { return veraSearchLibrary.marks.call(this, ids); },
    async moreOverlay(type, items) { return veraSearchLibrary.moreOverlay.call(this, type, items); },
    genreNames: null,
    names() { return veraSearchTmdb.names.call(this); },
    SPLIT: { "Action & Adventure": ["Action", "Adventure"], "Sci-Fi & Fantasy": ["Science Fiction", "Fantasy"], "War & Politics": ["War", "Politics"] },
    enrichRequest: null,
    async enrich(items, request) { return veraSearchTmdb.enrich.call(this, items, request); },
    ENRICH_DEADLINE: 14000,
    enrichTail: null,
    viewerStillActive() {
      const cur = typeof viewers !== "undefined" && viewers && typeof viewers.current === "function" ? viewers.current() : null;
      const id = cur ? cur.id : null;
      const stremioId = cur ? cur.stremioId : null;
      const policy = this.audienceTag();
      return () => {
        const current = typeof viewers !== "undefined" && viewers && typeof viewers.current === "function" ? viewers.current() : null;
        return (current ? current.id : null) === id
          && (current ? current.stremioId : null) === stremioId
          && this.audienceTag() === policy;
      };
    },
    libraryProfile() {
      return typeof veraStremio !== "undefined" && veraStremio.on() ? viewers.current().stremioId : null;
    },
    _libBuckets: {},
    _readLibBucket(key) {
      if (typeof viewerLibrary !== "undefined" && viewerLibrary && typeof viewerLibrary._bucket === "function") {
        return viewerLibrary._bucket(key).parsed;
      }
      if (typeof localStorage === "undefined") return null;
      let raw = "";
      try { raw = localStorage.getItem(key) || ""; } catch (_) { return null; }
      const prev = this._libBuckets[key];
      if (prev && prev.raw === raw) return prev.parsed;
      let parsed = null;
      if (raw) { try { parsed = JSON.parse(raw); } catch (_) { parsed = null; } }
      this._libBuckets[key] = { raw, parsed };
      return parsed;
    },
    async libraryFlags() {
      // Read the persisted account map without loading or changing LibraryWithFilters.
      const known = new Map(), now = Date.now();
      const profile = this.libraryProfile();
      const all = typeof viewerLibrary._rawRead === "function" ? viewerLibrary._rawRead(profile) : viewerLibrary.raw(profile);
      const vid = viewers.current().id;
      const baseMarks = typeof veraWatch._marksRead === "function" ? veraWatch._marksRead(vid, true) : veraWatch.marks(vid);
      const marks = veraWatch.settle(all, baseMarks, now);
      const vlOn = viewerLibrary.on();
      const skipMine = !vlOn && typeof viewerLibrary._rawRead === "function" && viewerLibrary.mine === viewerLibrary._stdMine;
      const ownItems = [];
      for (const [id, raw] of all) {
        if (!skipMine && !viewerLibrary.mine(id)) continue;
        const item = { ...raw };
        const ownProgress = !vlOn || viewerProgress.apply(item);
        // (false: the progress on the item is another viewer's; Library's filters and orders mustn't use it)
        item.ownProgress = !!ownProgress;
        // (watched as Stremio's core counts it, by its times watched: its player adds one and flags it together when a
        // video is done, and "not watched" clears only the count. The flag alone, left after a "not watched", read
        // as watched here, so a title marked not watched stayed watched: REV 49. As in Stremio's own apps, a film
        // marked not watched then isn't counted again by a rewatch (its player counts only while the flag is down,
        // and nothing lowers it for a film): Mark as watched does. A device-side count of rewatches was tried and
        // dropped in review: another device's later "not watched" couldn't undo it)
        // (REV 122: a series only when every episode that's out is watched: vera/watch.js)
        item.watched =
          !!ownProgress &&
          (veraWatch.episodic(raw) || (vlOn && veraWatch.shared(id))
            ? veraWatch.watchedBy(raw, now, marks)
            : !!(
              item.watched ||
              item.state?.timesWatched > 0
            ));
        known.set(id, item);
        if (item.ownProgress) ownItems.push(item);
      }
      // (a series whose episodes aren't known yet: asked for, for the next time)
      void veraWatch.fill(ownItems).catch(() => {});
      return known;
    },
    // Stremio can replace either saved bucket first. Only matching buckets count.
    libraryState() {
      const want = this.libraryProfile();
      if (!want || typeof localStorage === "undefined") return "ok";
      let ours = false, theirs = false;
      for (const key of ["library_recent", "library"]) {
        const saved = this._readLibBucket(key);
        if (saved?.uid === want) {
          ours = true;
          const items = saved.items;
          if (items && typeof items === "object") {
            for (const k in items) { if (Object.prototype.hasOwnProperty.call(items, k)) return "ok"; }
          }
        } else if (saved?.uid) theirs = true;
      }
      return theirs && !ours ? "theirs" : "empty";
    },
    // Stremio's own word on the library, where its core events reach the plugin (the phone and iPad apps' engine):
    // after "ProfileSwitched" the profile's library is on its way until Stremio has pulled it, planned a sync with
    // nothing to pull, or failed. On slow mobile data that took 28 s with no other word from Stremio, and Library
    // said "Make it yours" all along. Until then (a minute at most) an empty library is loading.
    librarySince: {},
    libraryHeard({ event, args } = {}) {
      if (event === "ProfileSwitched" && args && args.uid) this.librarySince[args.uid] = Date.now();
      // (the pulled titles saved: the profile they were saved for has its library; a pull names no profile, so a
      // late one for the last profile can't end the new one's wait: only a saved library that holds the titles
      // just saved ends its profile's wait, not the new profile's empty one saved before them: REV 48)
      else if (event === "LibraryItemsPushedToStorage" && args && Array.isArray(args.ids) && args.ids.length && Object.keys(this.librarySince).length) {
        for (const key of ["library_recent", "library"]) {
          try {
            const saved = JSON.parse(localStorage.getItem(key) || "null");
            if (saved && saved.uid && saved.items && args.ids.some((id) => id in saved.items)) delete this.librarySince[saved.uid];
          } catch (_) { /* not there */ }
        }
      }
      // (a sync with nothing to pull: the library is really empty, and Stremio has just synced it)
      else if (event === "LibrarySyncWithAPIPlanned" && args && args.uid && !(Array.isArray(args.plan) && Array.isArray(args.plan[0]) && args.plan[0].length)) {
        delete this.librarySince[args.uid];
        if (args.uid === viewers.current().stremioId) this.librarySyncAsked = { id: args.uid, at: Date.now() - 8000 };
      }
      // (REV 67: a library sync that failed, in the problem log, for the profile it was about: one that names another
      // profile isn't this viewer's. A pull names no profile, so it isn't logged: REV 67 review, round 3)
      if (event === "Error" && /SyncLibraryWithAPI|LibrarySyncWithAPIPlanned|LibraryItemsPulledFromAPI|LibraryItemsPushedToAPI/.test(JSON.stringify(args?.source || {}))) {
        const uid = args?.source?.args?.uid;
        if (!uid || uid === viewers.current().stremioId)
          globalThis.veraLog?.add("library", "syncFailed", { error: /fetch|network/i.test(JSON.stringify(args?.error || "")) ? "NetworkError" : undefined });
      }
      if (event === "Error" && /LibrarySyncWithAPIPlanned|LibraryItemsPulledFromAPI/.test(JSON.stringify(args || {}))) {
        const uid = args && args.source && args.source.args && args.source.args.uid;
        if (uid) delete this.librarySince[uid];
        else this.librarySince = {};
      }
    },
    libraryOnItsWay() {
      const id = viewers.current().stremioId;
      const at = id && this.librarySince[id];
      return !!at && Date.now() - at < 60000;
    },
    // This profile's library is empty: Stremio fetches it once, as the profile is switched to, and when that
    // was slow or failed it doesn't try again (Stremio's own app does on each window focus, which Vera's
    // hidden page never gets): it stayed empty, "Make it yours", until something else synced it. Stremio is
    // asked to sync it (as its app does), at most once a minute per profile; true for 8 s after asking.
    librarySync() {
      const id = viewers.current().stremioId;
      const now = Date.now();
      const last = this.librarySyncAsked;
      if (last && last.id === id && now - last.at < 60000) return now - last.at < 8000;
      if (!veraStremio.dispatch("Ctx", { action: "SyncLibraryWithAPI" })) return false;
      this.librarySyncAsked = { id, at: now };
      return true;
    },
    librarySyncAsked: null,
    // Stremio's library and account, pulled again when a profile is chosen and each time the app comes back to the
    // front (REV 44, the UX audit: Continue Watching was missing for minutes after a start, the saved library being
    // older than what other devices had watched, and only an empty one was ever synced). Stremio's own apps do it
    // at start and on every focus (stremio-web's App.js); here at most every 30 s.
    // Home's card picks a logo that reads on its art (REV 44, the UX audit; VeraBillboard.kt, VeraLogoPick): a title's
    // logos on TMDB, English and language-free ones, best voted first, as PNGs (an SVG wouldn't draw). None without
    // a TMDB key or an IMDb id. Kept while the app runs.
    logosKept: new Map(),
    async logos(type, id) { return veraSearchTmdb.logos.call(this, type, id); },
    freshen() {
      if (typeof platform !== "undefined" && typeof platform.resumeSync === "function") return platform.resumeSync();
      const fn = typeof window !== "undefined" && (window.__veraBridge?.resumeSync || window.__veraResumeSync || window.__dxbiEngine?.resumeSync);
      if (typeof fn === "function") return fn();
      return Promise.resolve({ ok: false, skipped: "unavailable", dispatched: [], failed: [] });
    },
    // The Library tab's search box: delegated to veraSearchLibrary (vera/search/library.js)
    _libWordsCache: new Map(),
    _libWords(s) { return veraSearchLibrary._libWords.call(this, s); },
    async library(query, all = false) { return veraSearchLibrary.library.call(this, query, all); },
    async watched(item, value, viewer, undo) { return veraSearchLibrary.watched.call(this, item, value, viewer, undo); },
    async metaAddons() { return veraSearchLibrary.metaAddons.call(this); },
    async metaItem(type, id, deadline, addons = null, still = () => true, good = () => true) {
      return veraSearchLibrary.metaItem.call(this, type, id, deadline, addons, still, good);
    },
    async count(raw) { return veraSearchTmdb.count.call(this, raw); },
    SPOT_BUDGET: 15000,
    SPOT_KEEP: 4000,
    async spotlight(raw, n = 6) { return veraSearchTmdb.spotlight.call(this, raw, n); },
    SPOT_LATE: Symbol("late"),
    async flags(items) {
      const known = await this.libraryFlags();
      return items.map((t) => {
        const i = known.get(t.id);
        return {
          ...t,
          watched: !!i?.watched,
          inLibrary: !!i && !i.removed && !i.temp,
        };
      });
    },
    session: null,
    catalogPaging: new Map(),
    async catalogPage(cat, f, page, viewer) { return veraSearchLibrary.catalogPage.call(this, cat, f, page, viewer); },
    // Whether TMDB title [a] comes before [b] in the order chosen (A to Z goes up, the rest go down; turned
    // around, the other way); level: no
    allFirst(a, b, f) {
      const value = (t) =>
        f.sort === "newest" ? t.release_date || t.first_air_date || ""
          : f.sort === "rated" ? Number(t.vote_average) || 0
          : f.sort === "votes" ? Number(t.vote_count) || 0
          : f.sort === "az" ? String(t.title || t.name || "").toLowerCase()
          : Number(t.popularity) || 0;
      const up = (f.sort === "az") !== !!f.reverse;
      const x = value(a), y = value(b);
      return up ? x < y : x > y;
    },
    // All, page by page: films and series each paged through TMDB's discover as their own, merged into one
    // list in the order chosen, 20 at a time (what's left of a TMDB page waits for the next one); a side whose
    // titles ran out is asked for its next page before anything else is taken, so the order holds across
    // pages. The pages made are kept (one asked for again is the same), per viewer and filters.
    allPaging: new Map(),
    ALL_PAGE_EMPTY_CAP: 6,
    async allPage(f, sides, page, viewer, check = null) {
      const checkCancel = () => { if (typeof check === "function") check(); };
      checkCancel();
      const policy = this.audienceTag();
      const allowAdult = this.allowAdult();
      const key = viewer + ":" + policy + ":" + JSON.stringify(f);
      if (page === 1 || !this.allPaging.has(key)) {
        this.allPaging.delete(key);
        while (this.allPaging.size >= 4) this.allPaging.delete(this.allPaging.keys().next().value);
        this.allPaging.set(key, { made: [], streams: sides.map((g) => ({ g, media: this.media(g), next: 1, last: 1, buf: [], total: 0 })) });
      }
      const st = this.allPaging.get(key);
      const left = (s) => s.next <= s.last;
      const emptyCap = Math.max(1, Number(this.ALL_PAGE_EMPTY_CAP) || 6);
      while (st.made.length < page) {
        checkCancel();
        // (built on a copy, kept only once the page is whole: a TMDB answer failing midway loses nothing,
        // the same page asked again starts from the same place)
        const before = st.streams;
        const streams = before.map((s) => ({ ...s, buf: s.buf.slice() }));
        const emptyFetches = streams.map(() => 0);
        const canFetch = (s, idx) => !s.buf.length && left(s) && emptyFetches[idx] < emptyCap;
        const out = [];
        while (out.length < 20) {
          // (a side with nothing left of its page is asked for its next one, again while a page brings
          // nothing that passes the filters, capped per call so sparse filters cannot spin 500 pages
          // while still advancing s.next so the next page load can continue)
          while (streams.some(canFetch)) {
            checkCancel();
            await Promise.all(streams.map(async (s, idx) => {
              if (!canFetch(s, idx)) return;
              const r = await this.discoverWithFallback(s.g, s.next);
              if (this.audienceTag() !== policy) return;
              s.total = Number(r.total_results) || 0;
              s.last = Math.min(Number(r.total_pages) || 0, 500);
              s.next++;
              s.buf = (r.results || []).filter((t) => this.accepts(t, s.g) && (allowAdult || !this.isAdultItem(t))).map((t) => ({ t, media: s.media }));
              if (!s.buf.length) emptyFetches[idx]++;
              else emptyFetches[idx] = 0;
            }));
            checkCancel();
          }
          if (this.audienceTag() !== policy) {
            if (this.allPaging.get(key) === st) this.allPaging.delete(key);
            throw new Error("Browse superseded");
          }
          const live = streams.filter((s) => s.buf.length);
          if (!live.length) break;
          const best = live.reduce((a, b) => (this.allFirst(b.buf[0].t, a.buf[0].t, f) ? b : a));
          out.push(best.buf.shift());
        }
        checkCancel();
        if (this.audienceTag() !== policy) {
          if (this.allPaging.get(key) === st) this.allPaging.delete(key);
          throw new Error("Browse superseded");
        }
        // (another request may have finished this page while TMDB was answering)
        if (st.streams !== before) continue;
        st.streams = streams;
        st.made.push(out);
        if (!out.length && !streams.some(left)) break;
      }
      checkCancel();
      if (this.audienceTag() !== policy) throw new Error("Browse superseded");
      return {
        rows: st.made[page - 1] || [],
        more: st.streams.some((s) => s.buf.length || left(s)),
        total: st.streams.reduce((n, s) => n + s.total, 0),
      };
    },
    // Moods state, Home pinned Mood rows, and rolling AI Mood paging live in vera/moods.js (REV 84).
    cancel(request) {
      if (this.session?.request === request) this.session.cancelled = true;
      if (this.enrichRequest === request) this.enrichRequest = null; // (typed-search details)
      this.pumpResolvers();
      return { ok: true };
    },
    // Which source answered each recent grid's page 1 ("installed" or "tmdb"), by viewer and filters: the last few,
    // so Back to a grid kept on the phone goes on from the same source (REV 175)
    browseSources: new Map(),
    keepBrowseSource(sig, source) {
      this.browseSources.delete(sig);
      this.browseSources.set(sig, source);
      while (this.browseSources.size > 16) this.browseSources.delete(this.browseSources.keys().next().value);
    },
    async browse(raw, page = 1, request = null) {
      if (request && this.session?.request === request) {
        const s = this.session;
        if (s.cancelled || !s.active()) throw new Error("Browse superseded");
        if (s.error) throw s.error;
        return this.browseResult(s);
      }
      if (this.session) this.session.cancelled = true;
      const s = { request, active: this.viewerStillActive(), items: [], more: false, total: null, pending: true };
      this.session = s;
      const valid = () => this.session === s && !s.cancelled && !s.error && s.active();
      const check = () => { if (!valid()) throw new Error("Browse superseded"); };
      const f = { ...this.defaults(), ...raw },
        viewer = viewers.current().id;
      s.filters = f;
      // (the grid's own signature, taken before a brand lookup fills in f.company: which source answered its page 1)
      const sourceSig = JSON.stringify([viewer, this.audienceTag(), f]);
      let items, more, total;
      // (TMDB not answering a moment ago: the installed catalogs, as without a key)
      // A later page follows its page 1's source (REV 175): a grid the installed catalogs began stays on them after
      // TMDB recovers, a TMDB grid asks TMDB even while it's failing (a failure shows Retry), and a grid Vera's catalog
      // began stays on the catalog, so a grid's pages never mix sources. One pin per grid (the last 16), so a detour
      // to another grid and Back keeps it.
      const pinnedSource = page > 1 ? this.browseSources.get(sourceSig) : null;
      const tmdbDown = pinnedSource ? pinnedSource === "installed" : this.tmdbFailedAt && Date.now() - this.tmdbFailedAt < 600000;
      // A person's, company's, network's or mood's grid is TMDB-backed: without a key it says so, never Cinemeta's
      // Popular under their name; with TMDB down a moment ago it asks TMDB all the same (a failure says so).
      // (New releases' fresh window too, REV 175: only TMDB knows streaming, disc and episode dates, and Cinemeta's
      // Popular under "New releases" would be ordinary popular titles)
      const scoped = !f.catalog && (this.scopedGrid(f) || !!f.mood || !!f.fresh);
      const keyless = scoped && !apiKey("tmdbKey");
      const needsKey = () => {
        Object.assign(s, { items: [], more: false, total: null, pending: false, failed: "Add a TMDB key in Vera's settings to see these titles.", needsTmdb: true });
        return this.browseResult(s);
      };
      // (a later page of a studio's or network's grid pinned to the catalog goes on without the key)
      if (keyless && pinnedSource !== "catalog") return needsKey();
      // (a production company named without an id, as TVDB lists them: TMDB's company of that name, else nothing)
      if (scoped && f.brandLookup && !(Number(f.company) > 0) && !(Number(f.network) > 0)) {
        // (without a key only page 1's answer, kept in brandIds, can name the company)
        // (a cached miss needs the key too: an unrelated grid's pin mustn't turn it into an empty answer)
        if (keyless && !this.brandIds.get(String(f.brandLookup.name || "").trim().toLowerCase())) return needsKey();
        let found;
        try {
          found = await this.brandIdOf(f.brandLookup);
        } catch (e) {
          check();
          Object.assign(s, { items: [], more: false, total: null, pending: false, failed: this.failText(e) });
          return this.browseResult(s);
        }
        check();
        if (!found) {
          Object.assign(s, { items: [], more: false, total: 0, pending: false });
          return this.browseResult(s);
        }
        f.company = found;
      }
      // Mood browse takes canonical precedence over stale catalog/person filters when a TMDB key is available.
      const isMoodBrowse = !!(f.mood && apiKey("tmdbKey") && veraMood && typeof veraMood.runMoodBrowse === "function");
      // Pin catalog vs TMDB source per Browse filter signature (excluding page) so pagination
      // never mixes catalog's 24-row composite order with TMDB's 20-row vote_average order.
      // Hidden gems (f.gems, REV 174) always ask the catalog's gem set, whatever the sort.
      // (New releases' fresh window, REV 175, is TMDB's digital/disc and episode dates: the catalog has only the
      // first release date, so a fresh list stays on TMDB whatever the sort)
      const catalogEligible = !f.mood && !f.catalog && !f.person && !(f.fresh && !f.gems)
        && (!!f.gems || (f.sort === "rated" && !(Number(f.maxVotes) > 0)))
        && typeof veraCatalog !== "undefined" && veraCatalog
        && typeof veraCatalog.browsePage === "function";
      // (page 1 needs a TMDB key, as every TMDB-backed grid; a later page of a pinned catalog grid stays on the
      // catalog even if the key went or TMDB went down: it never switches to Cinemeta part way)
      const useCatalog = catalogEligible && (
        (page === 1 && !!apiKey("tmdbKey") && veraCatalog.enabled()) ||
        (page > 1 && pinnedSource === "catalog")
      );
      if (keyless && !useCatalog) return needsKey();
      let catRes = null;
      if (useCatalog) {
        const kidsAge = this.viewerKidsAge();
        const isKids = this.isKidsViewer();
        // (a later page is asked for by the viewer, scrolling or tapping Retry: it goes out even during the
        // catalog's cooldown, so Retry after the Worker recovers really asks again)
        catRes = await veraCatalog.browsePage(f, page, { kidsAge, isKids, check, force: page > 1 }).catch(() => null);
        check();
        if (page === 1 && catRes && catRes.rows && catRes.rows.length) this.keepBrowseSource(sourceSig, "catalog");
      }
      const catalogAnswered = !!(catRes && Array.isArray(catRes.rows) && (catRes.rows.length || page > 1 || f.gems));
      if (useCatalog && page > 1 && !catalogAnswered) {
        // Pinned catalog session failed on page > 1: surface the failure so the UI shows Retry
        // rather than silently ending the list or mixing TMDB or Cinemeta into page 2.
        Object.assign(s, { items: [], more: false, total: null, pending: false, failed: "Vera's catalog could not be reached. Try again." });
        return this.browseResult(s);
      }
      // (a page 1 the catalog couldn't answer goes on as before: TMDB, or the installed catalogs while TMDB is down)
      // (the TMDB key removed part way through a TMDB grid: that page says so, never the installed catalogs' cards)
      if (pinnedSource === "tmdb" && !apiKey("tmdbKey")) return needsKey();
      const installedSource = !isMoodBrowse && !catalogAnswered && (!apiKey("tmdbKey") || (tmdbDown && !scoped) || f.catalog);
      if (page === 1 && !isMoodBrowse && !catalogAnswered) this.keepBrowseSource(sourceSig, installedSource ? "installed" : "tmdb");
      if (installedSource) {
        // (the phone's header then says the installed catalogs' order, not a TMDB order it didn't get: REV 175)
        s.installed = true;
        const cfg = await this.config(f.catalog ? "*" : f.type, false);
        check();
        // the catalog for one type: the one chosen, else Cinemeta's (by year for Newest, else its top)
        const pick = (type) =>
          cfg.catalogs.find((c) => c.key === f.catalog) ||
          cfg.catalogs.find(
            (c) =>
              c.official && c.key.split("|")[1] === type &&
              c.key.endsWith("|" + (f.sort === "newest" ? "year" : "top")),
          ) ||
          cfg.catalogs.find((c) => c.official && c.key.split("|")[1] === type);
        // (All: films and series each from their own, taken in turn; an addon's own list is one type's)
        // (an addon's list, as a Home row's See all: its films, its series, or both under All, whichever it has)
        const sides = f.catalog ? this.catalogSides(cfg.catalogs, f.catalog) : null;
        if (sides) s.types = sides.types;
        // (with a genre chosen, a side whose list doesn't take that genre is left out, not asked with it)
        const genre = Object.keys(f.genres || {}).find((k) => f.genres[k] === 1);
        const cats = sides ? (f.type === "all" ? [sides.movie, sides.series] : [f.type === "movie" ? sides.movie : sides.series])
            .filter((c) => c && (!genre || (c.acceptsGenre && (!c.genres.length || c.genres.includes(genre)))))
          : f.type !== "all" ? [pick(f.type === "movie" ? "movie" : "series")] : [pick("movie"), pick("series")];
        if (!cats.some(Boolean)) {
          Object.assign(s, { total: 0, pending: false });
          return this.browseResult(s);
        }
        const pages = await Promise.all(cats.map((cat) => (cat ? this.catalogPage(cat, f, page, viewer) : { items: [], more: false })));
        check();
        items = [];
        for (let i = 0; i < Math.max(...pages.map((p) => p.items.length)); i++) for (const p of pages) if (p.items[i]) items.push(p.items[i]);
        more = pages.some((p) => p.more);
        total = null;
      } else if (!isMoodBrowse && f.person && (Number(f.person.id) > 0 || String(f.person.name || "").trim())) {
        // Strict Cast & Crew credits browse (TMDB /discover/tv does not support with_people, so combined_credits
        // powers All, Films, and Series with every normal Search filter & sort applied cleanly).
        let cfg, tvGenres, pc;
        try {
          [cfg, tvGenres, pc] = await Promise.all([
            this.config(f.type),
            f.type === "all" ? this.get("genre/tv/list").then((r) => r.genres || [], () => []) : [],
            this.personCreditsPage(f, page),
          ]);
        } catch (e) {
          // (TMDB didn't answer for the person: said so, with Retry, not "0 titles")
          check();
          Object.assign(s, { items: [], more: false, total: null, pending: false, failed: this.failText(e) });
          return this.browseResult(s);
        }
        check();
        const resolveRows = (rows) => {
          const names = (id, media) => (media === "tv" && f.type === "all" ? tvGenres : cfg.genres).find((g) => g.id === id)?.name;
          const outItems = new Array(rows.length);
          let index = 0, prefix = 0;
          const settled = new Set();
          return Promise.all(
            Array.from({ length: Math.min(3, rows.length) }, async () => {
              while (index < rows.length) {
                if (!valid()) return;
                const i = index++,
                  { t, media } = rows[i];
                const adult = this.isAdultItem(t);
                const id = adult && !this.allowAdult()
                  ? null
                  : (t && typeof t._imdbId === "string" && /^tt\d+$/.test(t._imdbId))
                    ? t._imdbId
                    : await this.imdb(media, t.id, valid);
                if (!valid()) return;
                if (id && (!adult || this.allowAdult()))
                  outItems[i] = {
                    id,
                    tmdbId: Number(t.id),
                    type: media === "movie" ? "movie" : "series",
                    name: t.title || t.name,
                    poster: typeof tmdbImageUrl === "function" ? tmdbImageUrl(t.poster_path, "w500") : (t.poster_path ? "https://image.tmdb.org/t/p/w500" + t.poster_path : null),
                    year: (t.release_date || t.first_air_date || "").slice(0, 4),
                    released: t.release_date || t.first_air_date,
                    rating: t.vote_average,
                    genres: (t.genre_ids || []).map((gid) => names(gid, media)).filter(Boolean),
                    ...(adult ? { adult: true } : {}),
                  };
                settled.add(i);
                while (settled.has(prefix)) prefix++;
                s.items = outItems.slice(0, prefix).filter(Boolean);
              }
            }),
          ).then(() => outItems.filter(Boolean));
        };
        const resolve = resolveRows(pc.rows);
        more = pc.more;
        total = pc.total;
        s.more = more;
        s.total = total;
        resolve.then(() => { s.pending = false; }, (e) => { s.error = e; s.pending = false; });
        if (request) return this.browseResult(s);
        items = await resolve;
        check();
      } else {
        // (All: films and series asked together, each title as its own type)
        const sides = f.type === "all" ? this.sides(f).filter(Boolean) : [f];
        const stremioId = typeof viewers !== "undefined" && viewers.current ? (viewers.current().stremioId || null) : null;
        const resolveRows = (rows, cfg, tvGenres) => {
          const names = (id, media) => (media === "tv" && f.type === "all" ? tvGenres : cfg.genres).find((g) => g.id === id)?.name;
          const outItems = new Array(rows.length);
          let index = 0, prefix = 0;
          const settled = new Set();
          return Promise.all(
            Array.from({ length: Math.min(3, rows.length) }, async () => {
              while (index < rows.length) {
                if (!valid()) return;
                const i = index++,
                  { t, media } = rows[i];
                const adult = this.isAdultItem(t);
                const id = adult && !this.allowAdult()
                  ? null
                  : (t && typeof t._imdbId === "string" && /^tt\d+$/.test(t._imdbId))
                    ? t._imdbId
                    : await this.imdb(media, t.id, valid);
                if (!valid()) return;
                if (id && (!adult || this.allowAdult()))
                  outItems[i] = {
                    id,
                    tmdbId: Number(t.id),
                    type: media === "movie" ? "movie" : "series",
                    name: t.title || t.name,
                    poster: typeof tmdbImageUrl === "function" ? tmdbImageUrl(t.poster_path, "w500") : (t.poster_path ? "https://image.tmdb.org/t/p/w500" + t.poster_path : null),
                    year: (t.release_date || t.first_air_date || "").slice(0, 4),
                    released: t.release_date || t.first_air_date,
                    rating: t.vote_average,
                    genres: (t.genre_ids || [])
                      .map((id) => names(id, media))
                      .filter(Boolean),
                    ...(adult ? { adult: true } : {}),
                  };
                // Publish only a settled prefix, so later completions cannot reorder the grid.
                settled.add(i);
                while (settled.has(prefix)) prefix++;
                s.items = outItems.slice(0, prefix).filter(Boolean);
              }
            }),
          ).then(() => outItems.filter(Boolean));
        };

        const moodRes = veraMood && typeof veraMood.runMoodBrowse === "function"
          ? await veraMood.runMoodBrowse({ f, page, request, s, viewer, stremioId, sides, valid, check, resolveRows })
          : null;
        if (moodRes && moodRes.handled) {
          if (request) return moodRes.result;
          items = moodRes.items;
          more = moodRes.more;
          total = moodRes.total;
        } else {
          const pool = moodRes && moodRes.fallthrough ? moodRes.pool : null;
          if (pool && veraMood && typeof veraMood.fetchMoodFallthroughPage === "function") {
            const [cfg, tvGenres, ft] = await Promise.all([
              this.config(f.type),
              f.type === "all" ? this.get("genre/tv/list").then((r) => r.genres || [], () => []) : [],
              veraMood.fetchMoodFallthroughPage(pool, page, check),
            ]);
            check();
            const resolve = resolveRows(ft.rows, cfg, tvGenres);
            more = ft.more;
            total = pool.total;
            s.more = more;
            s.total = total;
            resolve.then(() => { s.pending = false; }, (e) => { s.error = e; s.pending = false; });
            if (request) return this.browseResult(s);
            items = await resolve;
            check();
          } else {
            if (catalogAnswered) {
              const [cfg, tvGenres] = await Promise.all([
                this.config(f.type),
                f.type === "all" ? this.get("genre/tv/list").then((r) => r.genres || [], () => []) : [],
              ]);
              check();
              const resolve = resolveRows(catRes.rows, cfg, tvGenres);
              more = !!catRes.more;
              total = catRes.total;
              s.more = more;
              s.total = total;
              resolve.then(() => { s.pending = false; }, (e) => { s.error = e; s.pending = false; });
              if (request) return this.browseResult(s);
              items = await resolve;
              check();
            } else {
              const sideFor = (sd) => {
                const m = this.media(sd);
                return pool && pool.usedFallback && pool.usedFallback[m] ? { ...sd, keywords: [] } : sd;
              };
              const effSides = sides.map(sideFor);
              if (!effSides.length) {
                Object.assign(s, { items: [], more: false, total: 0, pending: false });
                return this.browseResult(s);
              }
              const effF = effSides.length === 1 ? effSides[0] : f;
              const [cfg, tvGenres, page1] = await Promise.all([
                this.config(f.type),
                f.type === "all" ? this.get("genre/tv/list").then((r) => r.genres || [], () => []) : [],
                // (All: films and series merged across their pages, in the order chosen: allPage)
                // (one side: as itself, All with only films left asking films)
                effSides.length > 1 ? this.allPage(effF, effSides, page, viewer, check) : this.discoverWithFallback(effSides[0], page),
              ]);
              check();
              const allowAdultNow = this.allowAdult();
              let rows = effSides.length > 1 ? page1.rows
                : (page1.results || []).filter((t) => this.accepts(t, effSides[0]) && (allowAdultNow || !this.isAdultItem(t))).map((t) => ({ t, media: this.media(effSides[0]) }));
              if (pool && pool.ids) {
                rows = rows.filter((r) => !pool.ids.has(`${r.media}:${r.t.id}`));
                for (const r of rows) pool.ids.add(`${r.media}:${r.t.id}`);
              }
              const resolve = resolveRows(rows, cfg, tvGenres);
              more = effSides.length > 1 ? page1.more : page < Math.min(page1.total_pages || 0, 500);
              total = effSides.length > 1 ? page1.total : page1.total_results;
              s.more = more;
              s.total = total;
              resolve.then(() => { s.pending = false; }, (e) => { s.error = e; s.pending = false; });
              if (request) return this.browseResult(s);
              items = await resolve;
              check();
            }
          }
        }
      }
      check();
      Object.assign(s, { items, more, total, pending: false });
      return this.browseResult(s);
    },
    // An addon's list and its other types' (the same addon and id: a service's films and its series), with the
    // tabs they make: All when it has both. Anime, TV or channels are its series side.
    catalogSides(catalogs, key) { return veraSearchLibrary.catalogSides.call(this, catalogs, key); },
    async browseResult(s) {
      if (s.cancelled || !s.active()) throw new Error("Browse superseded");
      const f = s.filters;
      const pending = s.pending;
      const allowAdultBefore = this.allowAdult();
      const rawItems = (Array.isArray(s.items) ? s.items : []).filter((t) => allowAdultBefore || !this.isAdultItem(t));
      let items = await api.phone.veraKeep(rawItems);
      if (s.cancelled || !s.active()) throw new Error("Browse superseded");
      items = await this.flags(items);
      if (s.cancelled || !s.active()) throw new Error("Browse superseded");
      const allowAdultAfter = this.allowAdult();
      items = items.filter((t) => allowAdultAfter || !this.isAdultItem(t));
      const hidden = f.hideWatched ? items.filter((t) => t.watched).length : 0;
      return {
        items: f.hideWatched ? items.filter((t) => !t.watched) : items,
        more: s.more,
        total: s.total,
        hidden,
        pending,
        ...(s.types ? { types: s.types } : {}),
        ...(s.recipeSig ? { recipeSig: s.recipeSig } : {}),
        // (the grid couldn't be made: why, for the phone's error line and its Retry)
        ...(s.failed ? { failed: s.failed } : {}),
        ...(s.needsTmdb ? { needsTmdb: true } : {}),
        ...(s.installed ? { installed: true } : {}),
      };
    },
    async shortcuts(query) { return veraSearchTmdb.shortcuts.call(this, query); },
    personCache: new Map(),
    personCreditsCache: new Map(),
    brandCache: new Map(),
    async resolvePersonId(id, name, strict = false) { return veraSearchTmdb.resolvePersonId.call(this, id, name, strict); },
    async personInfo(id, name) { return veraSearchTmdb.personInfo.call(this, id, name); },
    async brandInfo(kind, id, name) { return veraSearchTmdb.brandInfo.call(this, kind, id, name); },
    // Whether a grid is one person's, company's or network's (TMDB's alone)
    scopedGrid(f) {
      return !!(
        (f.person && (Number(f.person.id) > 0 || String(f.person.name || "").trim())) ||
        Number(f.company) > 0 || Number(f.network) > 0 ||
        (f.brandLookup && String(f.brandLookup.name || "").trim())
      );
    },
    // A failure's words for the grid (TMDB's own errors carry no link or key: tmdbFetch)
    failText(e) {
      const m = String((e && e.message) || "");
      return /^(TMDB|Add a TMDB key)/.test(m) ? m : "TMDB could not be reached. Try again.";
    },
    brandIds: new Map(),
    async brandIdOf(lookup) { return veraSearchTmdb.brandIdOf.call(this, lookup); },
    async personCreditsPage(f, page) { return veraSearchTmdb.personCreditsPage.call(this, f, page); },
    async dismiss(id, viewer) { return veraSearchLibrary.dismiss.call(this, id, viewer); },
    async list(item, add, viewer = null) { return veraSearchLibrary.list.call(this, item, add, viewer); },
    // Recommendations, taste, More like this and Moods live in vera/reco/*; the calls the app makes
    // on veraSearch are handed on to them (all targets include veraMood).
    noteForYouSignal(...a) { return veraSignals.noteForYouSignal(...a); },
    setRatingListener(...a) { return veraSignals.setRatingListener(...a); },
    flushForYouSignals(...a) { return veraSignals.flushForYouSignals(...a); },
    clearSignalShares(...a) { return veraSignals.clearSignalShares(...a); },
    forYouSignalsFor(...a) { return veraSignals.forYouSignalsFor(...a); },
    activeDismissedIds(...a) { return veraSignals.activeDismissedIds(...a); },
    activeLikedIds(...a) { return veraSignals.activeLikedIds(...a); },
    withoutDismissed(...a) { return veraSignals.withoutDismissed(...a); },
    forYou(...a) { return veraRecs.forYou(...a); },
    trimTmdbCache(...a) { return veraRecs.trimTmdbCache(...a); },
    demoteCrossRow(...a) { return veraRecs.demoteCrossRow(...a); },
    activeBillboardIds(...a) { return veraRecs.activeBillboardIds(...a); },
    tasteSnapshot(...a) { return veraRecs.tasteSnapshot(...a); },
    genres(...a) { return veraRecs.genres(...a); },
    recentBillboardCandidates(...a) { return veraBillboardPool.recentBillboardCandidates(...a); },
    curateBillboardPool(...a) { return veraBillboardPool.curateBillboardPool(...a); },
    tasteIsDismissed(...a) { return veraTaste.tasteIsDismissed(...a); },
    more(...a) { return veraMoreLike.more(...a); },
    moodsState(...a) { return veraMood.moodsState(...a); },
    moodToFilter(...a) { return veraMood.moodToFilter(...a); },
    moodRows(...a) { return veraMood.moodRows(...a); },
    createCustomMood(...a) { return veraMood.createCustomMood(...a); },
    updateCustomMood(...a) { return veraMood.updateCustomMood(...a); },
    setMoodSearchConsent(...a) { return veraMood.setMoodSearchConsent(...a); },
    setAdultContent(...a) { return veraMood.setAdultContent(...a); },
    searchMoodSeeds(...a) { return veraMood.searchMoodSeeds(...a); },
    moodSuggestions(...a) { return veraMood.moodSuggestions(...a); },
    toggleMoodFavorite(...a) { return veraMood.toggleMoodFavorite(...a); },
    toggleMoodPin(...a) { return veraMood.toggleMoodPin(...a); },
    deleteCustomMood(...a) { return veraMood.deleteCustomMood(...a); },
    restoreCustomMood(...a) { return veraMood.restoreCustomMood(...a); },
  };
  // (Stremio's core events, where they reach the plugin: the phone and iPad apps' engine calls each of these. A
  // plugin loaded again replaces the last one's listener, so it doesn't keep that copy alive)
  if (typeof window !== "undefined") {
    const heard = (window.__veraCoreEvents = window.__veraCoreEvents || []);
    const last = heard.indexOf(window.__veraLibraryHeard);
    if (last >= 0) heard.splice(last, 1);
    window.__veraLibraryHeard = (e) => veraSearch.libraryHeard(e);
    heard.push(window.__veraLibraryHeard);
  }
