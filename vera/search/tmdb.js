// Vera: TMDB lookup, enrichment, poster/logo/spotlight, person/brand & credits helpers for veraSearch.
// Bound onto veraSearch via `.call(this, ...)` so caches and test overrides on veraSearch stay 100% compatible.
import { isAdultMetaRow } from "../reco/host.js";
import { tmdbImageUrl } from "../reco/providers/tmdb-img.js";

const searchTmdbImg = (path, size, opts) => (typeof tmdbImageUrl === "function"
  ? tmdbImageUrl(path, size, opts)
  : (path ? "https://image.tmdb.org/t/p/" + size + path : (opts && "empty" in opts ? opts.empty : null)));

const searchMarked = (s, row) => typeof s.isAdultItem === "function" ? s.isAdultItem(row) : isAdultMetaRow(row);

export const veraSearchTmdb = {
  async poster(type, id, failed) {
    const kind = type === "movie" ? "movie" : "series";
    if (!/^tt\d+$/.test(id || "")) return { poster: null };
    const skip = new Set(Array.isArray(failed) ? failed : []);
    const allowAdult = this.allowAdult();
    const key = kind + ":" + id + (allowAdult ? ":ad" : "");
    let s = this.posters.get(key);
    if (!s) {
      s = { list: [], step: 0, done: false, misses: 0, tmdbMissed: false, round: 0, busy: null };
      this.posters.set(key, s);
    }
    const round = s.round, started = Date.now();
    for (;;) {
      if (s.adult && !(allowAdult && this.allowAdult())) return { poster: null };
      const hit = s.list.find((u) => !skip.has(u));
      if (hit) return { poster: hit };
      if (s.done) return { poster: null };
      if (s.round !== round) return { poster: null, retry: true };
      if (Date.now() - started > this.POSTER_BUDGET) return { poster: null, more: true };
      if (!s.busy) s.busy = this.nextPoster(s, kind, id, allowAdult).finally(() => { s.busy = null; });
      await s.busy;
    }
  },

  async nextPoster(s, kind, id, startedOn) {
    if (s.step === 0) {
      s.step = 1;
      if (!apiKey("tmdbKey")) return;
      try {
        const matches = this.found(await this.tmdbFind(id), kind);
        if (matches.some((x) => searchMarked(this, x))) s.adult = true;
        const hit = matches.find((x) => x.poster_path);
        if (hit) s.list.push(searchTmdbImg(hit.poster_path, "w342"));
      } catch (err) {
        s.misses++;
        s.tmdbMissed = true;
        log("search poster: TMDB lookup failed, asking the addons", err && err.message);
      }
      return;
    }
    if (!s.addons) {
      const ctx = await core().getState("ctx");
      const servesMeta = (m) => {
        if (typeof addonServes === "function") return addonServes(m, "meta", kind, id);
        if (!m || !Array.isArray(m.resources)) return false;
        const r = m.resources.find((x) => (typeof x === "string" ? x : x && x.name) === "meta");
        if (!r) return false;
        const isFull = typeof r === "object";
        const types = isFull ? (Array.isArray(r.types) ? r.types : []) : (Array.isArray(m.types) ? m.types : []);
        if (!types.includes(kind)) return false;
        const prefixes = isFull ? r.idPrefixes : m.idPrefixes;
        return !Array.isArray(prefixes) || !prefixes.length || prefixes.some((p) => typeof p === "string" && String(id).startsWith(p));
      };
      s.addons = (ctx?.profile?.addons || []).filter((a) => {
        const m = a && a.manifest;
        if (!m || m.id === "com.linvo.cinemeta" || typeof a.transportUrl !== "string") return false;
        return servesMeta(m);
      });
    }
    const a = s.addons[s.step - 1];
    if (!a) {
      if (s.misses) {
        s.step = s.tmdbMissed ? 0 : 1;
        s.addons = null;
        s.misses = 0;
        s.tmdbMissed = false;
        s.round++;
      } else s.done = true;
      return;
    }
    s.step++;
    const markedSource = searchMarked(this, a.manifest);
    if (markedSource && !(startedOn && this.allowAdult())) return;
    const url = metadataSource.url(a, "meta", kind, id);
    if (!url) return;
    const r = await fetch(url, { signal: AbortSignal.timeout(10000) }).catch(() => null);
    const j = r && r.ok ? await r.json().catch(() => null) : null;
    if (!j) { s.misses++; return; }
    if (markedSource || searchMarked(this, j.meta)) s.adult = true;
    const p = j.meta && j.meta.poster;
    if (typeof p === "string" && /^https:\/\//.test(p) && !/metahub\.space/.test(p) && !this.PLACEHOLDER.test(p) && !s.list.includes(p)) s.list.push(p);
  },

  cachedLanguage(id, type) {
    if (!id) return undefined;
    const key = (type === "movie" ? "m:" : "s:") + id;
    return this.langCache.has(key) ? this.langCache.get(key) : undefined;
  },

  async warmLanguage(id, type) {
    const clean = String(id || "");
    if (!apiKey("tmdbKey") || !/^tt[0-9]+$/.test(clean)) return null;
    const key = (type === "movie" ? "m:" : "s:") + clean;
    if (this.langCache.has(key)) return this.langCache.get(key);
    try {
      const body = await this.tmdbFind(clean);
      if (!body || typeof body !== "object") return null;
      const hits = type === "movie"
        ? (body.movie_results || [])
        : [...(body.tv_results || []), ...(body.movie_results || [])];
      const lang = hits[0] && hits[0].original_language ? String(hits[0].original_language) : null;
      this.langCache.set(key, lang);
      if (this.langCache.size > 2000) this.langCache.delete(this.langCache.keys().next().value);
      return lang;
    } catch (_) {
      return null;
    }
  },

  found(r, kind) {
    const mine = kind === "movie" ? r && r.movie_results : r && r.tv_results,
      other = kind === "movie" ? r && r.tv_results : r && r.movie_results;
    return [...(mine || []), ...(other || [])].filter(Boolean);
  },

  names() {
    if (!this.genreNames) {
      const p = Promise.all([this.get("genre/movie/list"), this.get("genre/tv/list")]).then(([a, b]) => {
        const m = new Map();
        for (const g of [...(a.genres || []), ...(b.genres || [])]) m.set(g.id, g.name);
        return m;
      });
      this.genreNames = p;
      p.catch(() => { if (this.genreNames === p) this.genreNames = null; });
    }
    return this.genreNames;
  },

  async enrich(items, request) {
    if (!apiKey("tmdbKey")) return { tmdb: false, details: {}, failed: 0, late: 0 };
    this.enrichRequest = request;
    const queue = (Array.isArray(items) ? items : []).filter((t) => t && /^tt\d+$/.test(t.id || ""));
    const total = queue.length, details = {};
    let failed = 0, expired = false, timer = null;
    const before = this.enrichTail;
    const work = (async () => {
      if (before) await before;
      const names = await this.names();
      await Promise.all([0, 1, 2].map(async () => {
        while (queue.length && !expired && this.enrichRequest === request) {
          const t = queue.shift();
          try {
            const hit = this.found(await this.tmdbFind(t.id), t.type === "movie" ? "movie" : "series")[0];
            if (expired) return;
            if (!hit) { details[t.id] = null; continue; }
            const ids = Array.isArray(hit.genre_ids) ? hit.genre_ids : [];
            const genres = [...new Set(ids.flatMap((g) => {
              const n = names.get(g);
              return n ? this.SPLIT[n] || [n] : [];
            }))];
            details[t.id] = {
              genres,
              rating: hit.vote_count >= 10 && typeof hit.vote_average === "number" ? Math.round(hit.vote_average * 10) / 10 : null,
              anime: ids.includes(16) && hit.original_language === "ja",
              votes: Number(hit.vote_count) || 0,
              popularity: Number(hit.popularity) || 0,
            };
          } catch (err) {
            if (expired) return;
            failed++;
            log("search details: TMDB lookup failed", err && err.message);
          }
        }
      }));
    })();
    const tail = work.catch(() => {});
    this.enrichTail = tail;
    tail.then(() => { if (this.enrichTail === tail) this.enrichTail = null; });
    const deadline = new Promise((resolve) => { timer = setTimeout(() => resolve(false), this.ENRICH_DEADLINE); });
    try {
      const finished = await Promise.race([work.then(() => true), deadline]);
      if (!finished) {
        expired = true;
        work.catch(() => {});
      }
    } finally {
      clearTimeout(timer);
    }
    const late = total - failed - Object.keys(details).length;
    return { tmdb: true, details: { ...details }, failed, late, superseded: this.enrichRequest !== request };
  },

  async logos(type, id) {
    if (!apiKey("tmdbKey") || !/^tt\d+$/.test(String(id || ""))) return { logos: [] };
    const allowAdult = this.allowAdult();
    const key = type + ":" + id + (allowAdult ? ":ad" : "");
    if (this.logosKept.has(key)) return { logos: this.logosKept.get(key) };
    try {
      const found = await this.get("find/" + id, { external_source: "imdb_id" });
      const tv = (found && found.tv_results) || [], movie = (found && found.movie_results) || [];
      const [kind, hit] = type === "series" ? (tv[0] ? ["tv", tv[0]] : ["movie", movie[0]]) : (movie[0] ? ["movie", movie[0]] : ["tv", tv[0]]);
      if (!hit || (searchMarked(this, hit) && !(allowAdult && this.allowAdult()))) return { logos: [] };
      const img = await this.get(kind + "/" + hit.id + "/images", { include_image_language: "en,null" });
      if ((searchMarked(this, hit) || searchMarked(this, img)) && !(allowAdult && this.allowAdult())) return { logos: [] };
      const logos = ((img && img.logos) || [])
        .filter((l) => l && /\.png$/i.test(l.file_path || ""))
        .sort((a, b) => (a.iso_639_1 === "en" ? 0 : 1) - (b.iso_639_1 === "en" ? 0 : 1) || (b.vote_average || 0) - (a.vote_average || 0))
        .slice(0, 6)
        .map((l) => searchTmdbImg(l.file_path, "w500"));
      this.logosKept.set(key, logos);
      while (this.logosKept.size > 300) this.logosKept.delete(this.logosKept.keys().next().value);
      return { logos };
    } catch (_) {
      return { logos: [] };
    }
  },

  async count(raw) {
    const f = { ...this.defaults(), ...raw };
    if (!apiKey("tmdbKey") || f.catalog) return { total: null };
    if (f.brandLookup && !(Number(f.company) > 0) && !(Number(f.network) > 0)) {
      const id = await this.brandIdOf(f.brandLookup);
      if (!id) return { total: 0 };
      f.company = id;
    }
    const ask = (g) => (Array.isArray(g.keywords) && g.keywords.length
      ? this.discoverWithFallback(g, 1)
      : this.get("discover/" + this.media(g), this.params(g, 1)));
    if (f.type === "all") {
      const both = await Promise.all(this.sides(f).map((g) => (g ? ask(g) : null)));
      return { total: both.reduce((n, r) => n + (Number(r && r.total_results) || 0), 0) };
    }
    const r = await ask(f);
    return { total: r.total_results };
  },

  async spotlight(raw, n = 6) {
    const f = { ...this.defaults(), ...raw };
    if (!apiKey("tmdbKey")) return { items: [] };
    const stillActive = this.viewerStillActive();
    const until = Date.now() + this.SPOT_BUDGET;
    const left = () => Math.max(0, until - Date.now());
    const within = (p, ms) => {
      let timer;
      return Promise.race([p, new Promise((resolve) => { timer = setTimeout(() => resolve(this.SPOT_LATE), ms); })]).finally(() => clearTimeout(timer));
    };
    let rows = null;
    if (f.gems && typeof veraCatalog !== "undefined" && veraCatalog && typeof veraCatalog.browsePage === "function" && veraCatalog.enabled()) {
      const kidsAge = this.viewerKidsAge();
      const isKids = this.isKidsViewer();
      const c = await within(veraCatalog.browsePage(f, 1, { kidsAge, isKids, limit: n + 18 }).catch(() => null), left());
      if (!stillActive()) return { items: [], incomplete: false };
      if (c === this.SPOT_LATE) return { items: [], incomplete: true };
      const allowAdultNow = this.allowAdult();
      if (c && Array.isArray(c.rows)) rows = c.rows.filter(({ t }) => t.poster_path && t.backdrop_path && (allowAdultNow || !this.isAdultItem(t))).slice(0, n + 6);
    }
    if (!rows && f.type === "all") {
      const sides = await Promise.all(this.sides(f).filter(Boolean).map((side) => this.spotlight({ ...side, gems: false }, n)));
      if (!stillActive()) return { items: [], incomplete: false };
      const items = [];
      for (let i = 0; i < n; i++) for (const side of sides) if (side.items[i]) items.push(side.items[i]);
      return { items: items.slice(0, n), incomplete: sides.some((side) => side.incomplete) };
    }
    if (!rows) {
      const media = this.media(f);
      const r = await within(this.get("discover/" + media, this.params(f, 1)), left());
      if (!stillActive()) return { items: [], incomplete: false };
      if (r === this.SPOT_LATE) return { items: [], incomplete: true };
      const allowAdultNow = this.allowAdult();
      rows = (r.results || []).filter((t) => this.accepts(t, f) && t.poster_path && t.backdrop_path && (allowAdultNow || !this.isAdultItem(t))).slice(0, n + 6).map((t) => ({ t, media }));
    }
    let expired = false;
    const ids = rows.map(({ t }) => (typeof t._imdbId === "string" && /^tt\d+$/.test(t._imdbId) ? t._imdbId : null));
    const lookups = rows.map(({ t, media }, i) => ids[i] ? Promise.resolve() : this.imdb(media, t.id, () => !expired && stillActive()).then((id) => { ids[i] = id || null; }, () => {}));
    const all = await within(Promise.all(lookups), Math.max(0, left() - this.SPOT_KEEP));
    expired = true;
    if (!stillActive()) return { items: [], incomplete: false };
    const found = [];
    const allowAdultBeforeKeep = this.allowAdult();
    for (const [i, { t, media }] of rows.entries()) {
      const id = ids[i];
      const adult = this.isAdultItem(t);
      if (!id || (adult && !allowAdultBeforeKeep)) continue;
      found.push({
        id,
        type: media === "movie" ? "movie" : "series",
        name: t.title || t.name,
        poster: searchTmdbImg(t.poster_path, "w342"),
        background: searchTmdbImg(t.backdrop_path, "w780"),
        ...(adult ? { adult: true } : {}),
      });
    }
    const kept = await within(api.phone.veraKeep(found), Math.max(1, left()));
    if (!stillActive()) return { items: [], incomplete: false };
    if (kept === this.SPOT_LATE) return { items: [], incomplete: true };
    const undecided = found.some((x) => api.phone.veraVerdict(x.type, x.id) === null);
    let items = kept;
    if (f.hideWatched && items.length) {
      const flagged = await within(this.flags(items), Math.max(1, left()));
      if (!stillActive()) return { items: [], incomplete: false };
      if (flagged === this.SPOT_LATE) return { items: [], incomplete: true };
      items = (flagged || []).filter((t) => !t.watched);
    }
    return { items: items.slice(0, n), incomplete: all === this.SPOT_LATE || undecided };
  },

  async shortcuts(query) {
    if (!apiKey("tmdbKey")) return { people: [] };
    const allowAdult = this.allowAdult();
    const r = await this.get("search/person", { query, include_adult: allowAdult });
    const allowAdultNow = this.allowAdult();
    const words = (value) =>
      String(value)
        .normalize("NFKC")
        .toLocaleLowerCase("en")
        .match(/[\p{L}\p{N}]+/gu) || [];
    const needle = words(query);
    const seen = new Set();
    const people = (r.results || [])
      .filter((p) => {
        if (p && p.adult === true && !allowAdultNow) return false;
        const nameWords = words(p.name);
        const matches =
          needle.length > 0 &&
          nameWords.some((_, i) =>
            needle.every((word, j) => nameWords[i + j] === word),
          );
        const key = nameWords.join(" ");
        if (!matches || !(p.popularity >= 3) || seen.has(key)) return false;
        seen.add(key);
        return true;
      })
      .slice(0, 2)
      .map((p) => ({
        id: p.id,
        name: p.name,
        role: p.known_for_department || "Person",
        photo: searchTmdbImg(p.profile_path, "w185"),
      }));
    return { people };
  },

  async resolvePersonId(id, name, strict = false) {
    if (Number(id) > 0) return Number(id);
    const q = String(name || "").trim();
    if (!q || !apiKey("tmdbKey")) return null;
    const r = await this.get("search/person", { query: q, include_adult: this.allowAdult() }).catch((e) => {
      if (strict) throw e;
      return null;
    });
    const list = ((r && r.results) || []).filter((p) => p && (!p.adult || this.allowAdult()));
    const exact = list.find((p) => p && String(p.name || "").toLowerCase() === q.toLowerCase()) || list[0];
    return exact && Number(exact.id) > 0 ? Number(exact.id) : null;
  },

  async personInfo(id, name) {
    if (!apiKey("tmdbKey")) return null;
    const allowAdult = this.allowAdult();
    const pid = await this.resolvePersonId(id, name);
    if (!pid) return null;
    const visible = (p) => !searchMarked(this, p) || (allowAdult && this.allowAdult());
    if (this.personCache.has(pid)) {
      const person = this.personCache.get(pid);
      return visible(person) ? person : null;
    }
    const d = await this.get("person/" + pid).catch(() => null);
    if (!d || !d.id || !visible(d)) return null;
    const out = {
      ...(searchMarked(this, d) ? { adult: true } : {}),
      id: d.id,
      name: String(d.name || name || ""),
      department: String(d.known_for_department || ""),
      birthday: d.birthday ? String(d.birthday) : null,
      deathday: d.deathday ? String(d.deathday) : null,
      place: d.place_of_birth ? String(d.place_of_birth) : null,
      bio: d.biography ? String(d.biography).trim() : null,
      photo: searchTmdbImg(d.profile_path, "w300", { validate: true }),
    };
    this.personCache.set(pid, out);
    while (this.personCache.size > 80) this.personCache.delete(this.personCache.keys().next().value);
    return out;
  },

  async brandInfo(kind, id, name) {
    if (!apiKey("tmdbKey")) return null;
    const isNet = kind === "network";
    let bid = Number(id) > 0 ? Number(id) : null;
    if (!bid && !isNet && String(name || "").trim()) {
      const r = await this.get("search/company", { query: String(name).trim() }).catch(() => null);
      const list = (r && r.results) || [];
      const hit = list.find((c) => c && String(c.name || "").toLowerCase() === String(name).trim().toLowerCase()) || list[0];
      if (hit && Number(hit.id) > 0) bid = Number(hit.id);
    }
    if (!bid) return null;
    const key = (isNet ? "n:" : "c:") + bid;
    if (this.brandCache.has(key)) return this.brandCache.get(key);
    const d = await this.get((isNet ? "network/" : "company/") + bid).catch(() => null);
    if (!d || !d.id) return null;
    const out = {
      id: d.id,
      kind: isNet ? "network" : "studio",
      name: String(d.name || name || ""),
      headquarters: d.headquarters ? String(d.headquarters).trim() : null,
      country: d.origin_country ? String(d.origin_country).trim() : null,
      description: d.description ? String(d.description).trim() : null,
      logo: searchTmdbImg(d.logo_path, "w300", { validate: true }),
    };
    this.brandCache.set(key, out);
    while (this.brandCache.size > 80) this.brandCache.delete(this.brandCache.keys().next().value);
    return out;
  },

  async brandIdOf(lookup) {
    const name = String((lookup && lookup.name) || "").trim();
    if (!name || (lookup && lookup.kind === "network")) return null;
    const key = name.toLowerCase();
    if (this.brandIds.has(key)) return this.brandIds.get(key);
    const r = await this.get("search/company", { query: name });
    const list = (r && Array.isArray(r.results) && r.results) || [];
    const hit = list.find((c) => c && String(c.name || "").toLowerCase() === key) || list[0];
    const id = hit && Number(hit.id) > 0 ? Number(hit.id) : null;
    this.brandIds.set(key, id);
    while (this.brandIds.size > 80) this.brandIds.delete(this.brandIds.keys().next().value);
    return id;
  },

  async personCreditsPage(f, page) {
    const pid = await this.resolvePersonId(f.person?.id, f.person?.name, true);
    if (!pid) return { rows: [], more: false, total: 0 };
    const allowAdult = this.allowAdult();
    const cacheKey = `${pid}:${allowAdult ? 1 : 0}`;
    let raw = this.personCreditsCache.get(cacheKey);
    if (!raw) {
      const r = await this.get("person/" + pid + "/combined_credits");
      if (!r || typeof r !== "object" || (!Array.isArray(r.cast) && !Array.isArray(r.crew))) throw new Error("TMDB could not be reached. Try again.");
      const map = new Map();
      const add = (list) => {
        for (const x of Array.isArray(list) ? list : []) {
          if (!x || !x.id || (x.media_type !== "movie" && x.media_type !== "tv") || (this.isAdultItem(x) && !allowAdult)) continue;
          const gids = Array.isArray(x.genre_ids) ? x.genre_ids : [];
          if (x.media_type === "tv" && (gids.includes(10767) || gids.includes(10763)) && (Number(x.episode_count) || 0) < 15) continue;
          if (typeof x.character === "string" && /^\s*(?:self|himself|herself)\b/i.test(x.character) && (x.media_type !== "tv" || (Number(x.episode_count) || 0) < 10)) continue;
          const k = x.media_type + ":" + x.id;
          if (!map.has(k)) map.set(k, { t: x, media: x.media_type });
        }
      };
      add(r && r.cast);
      add(r && r.crew);
      raw = [...map.values()];
      this.personCreditsCache.set(cacheKey, raw);
      while (this.personCreditsCache.size > 40) this.personCreditsCache.delete(this.personCreditsCache.keys().next().value);
    }
    if (this.allowAdult() !== allowAdult) throw new Error("Browse superseded");
    const isKids = this.isKidsViewer();
    const kidsBannedFilm = isKids ? new Set([27, 53, 80, 10752, 10749]) : null;
    const kidsBannedTv = isKids ? new Set([10768, 80]) : null;
    const today = new Date().toISOString().slice(0, 10);
    const incEntries = Object.entries(f.genres || {}).filter(([, v]) => v === 1).map(([k]) => Number(k));
    const excEntries = Object.entries(f.genres || {}).filter(([, v]) => v === -1).map(([k]) => Number(k));
    const filtered = raw.filter(({ t, media }) => {
      if (f.type === "movie" && media !== "movie") return false;
      if (f.type === "series" && media !== "tv") return false;
      const gids = Array.isArray(t.genre_ids) ? t.genre_ids : [];
      const kb = media === "tv" ? kidsBannedTv : kidsBannedFilm;
      if (kb && gids.some((g) => kb.has(g))) return false;
      if (incEntries.length) {
        const want = media === "tv" && f.type === "all" ? incEntries.map((g) => this.TV_GENRE[g] || g) : incEntries;
        if (!want.every((g) => gids.includes(g))) return false;
      }
      if (excEntries.length) {
        const ban = media === "tv" && f.type === "all" ? excEntries.map((g) => this.TV_GENRE[g] || g) : excEntries;
        if (ban.some((g) => gids.includes(g))) return false;
      }
      const dt = String(t.release_date || t.first_air_date || "");
      if (!f.unreleased && (!dt || dt > today)) return false;
      const votes = Number(t.vote_count) || 0;
      if ((f.rating > 0 || f.sort === "rated") && votes < 100) return false;
      if (f.rating > 0 && (Number(t.vote_average) || 0) < f.rating) return false;
      if (Number(f.recentDays) > 0 && dt < new Date(Date.now() - Number(f.recentDays) * 86400000).toISOString().slice(0, 10)) return false;
      if (Number(f.maxVotes) > 0 && (votes > Number(f.maxVotes) || votes < 50)) return false;
      if (!this.accepts(t, f)) return false;
      return true;
    });
    filtered.sort((a, b) => (this.allFirst(a.t, b.t, f) ? -1 : this.allFirst(b.t, a.t, f) ? 1 : 0));
    const start = (Math.max(1, page) - 1) * 20;
    const rows = filtered.slice(start, start + 20);
    return { rows, more: start + 20 < filtered.length, total: filtered.length };
  },
};
