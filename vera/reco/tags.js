// Vera: multi-DB tag & genre enrichment (REV 84). Caches thematic tags, networks/studios, and cross-DB genres from
// TMDB keywords, AniList (anime), TheTVDB (with a TVDB key: its sub-genres, settings, themes and genres; REV 114),
// TVmaze (series), and any installed non-Cinemeta metadata addon (e.g. AIOMetadata) into
// localStorage["vera.forYouTags"] (30d TTL, max 900 entries), with raw-string memoized lookups, zero-network
// IMDb->TMDB resolution, and a polite bounded background warming queue. Seams: search (TMDB requests), watch,
// genres.
import { resolveHost, isAdultMetaRow } from "./host.js";
import { createAnilistClient } from "./providers/anilist.js";
import { createTvdbClient } from "./providers/tvdb.js";

export function createTags(deps = {}) {
  const host = resolveHost(deps.host);
  const veraSearch = deps.search;
  const veraWatch = deps.watch;
  const veraGenres = deps.genres;
  const veraCatalog = deps.catalog;
  const anilist = deps.anilist || createAnilistClient({ host });
  const tvdb = deps.tvdb || createTvdbClient({ host });
  return {
    anilist,
    tvdb,
    TAG_CACHE_TTL: 30 * 86400000,
    TAG_CACHE_MAX: 900,
    WARM_QUEUE_MAX: 32,
    WARM_COOLDOWN_MS: 5 * 60e3,
    ANILIST_MAX_PER_MIN: anilist.MAX_PER_MIN,
    warming: false,
    warmCooldownUntil: 0,
    get anilistCooldownUntil() { return anilist.cooldownUntil; },
    set anilistCooldownUntil(v) { anilist.cooldownUntil = v; },
    get anilistReqTimes() { return anilist.reqTimes; },
    set anilistReqTimes(v) { anilist.reqTimes = v; },
    warmQueue: new Map(),
    _tagsRaw: null,
    _tagsParsed: null,
    _tmdbRaw: null,
    _tmdbParsed: null,
    _imdbToTmdb: null,

    // Shared AniList rate budget & 429 cooldown across veraTags warming, Mood AniList discovery, and More Like This.
    anilistCanRequest(now = Date.now()) {
      return anilist.canRequest(now);
    },
    anilistNoteRequest(now = Date.now()) {
      anilist.noteRequest(now);
    },
    anilistTripCooldown(ms = 60000, now = Date.now()) {
      anilist.tripCooldown(ms, now);
    },

    // Single cache merge API so multi-DB discovery lenses (e.g. AniList) enrich vera.forYouTags without clobbering warm() fields.
    mergeTags(type, tmdbId, source, extraTags = [], extraNet = "") {
      if (!tmdbId || (!Array.isArray(extraTags) && !extraNet)) return;
      const media = type === "movie" ? "movie" : "tv";
      const key = `${media}/${tmdbId}`;
      const cleanTag = (s) => String(s || "").replace(/[|\[\]\r\n]+/g, " ").replace(/\s+/g, " ").trim();
      const storeObj = this.readTags();
      const prev = storeObj.items[key] && typeof storeObj.items[key] === "object" ? storeObj.items[key] : null;
      const seen = new Set();
      const merged = [];
      const add = (raw) => {
        const t = cleanTag(raw);
        if (!t || t.length < 2 || t.length > 36) return;
        const low = t.toLowerCase();
        if (seen.has(low) || merged.length >= this.TAGS_MAX) return;
        seen.add(low);
        merged.push(t);
      };
      if (prev && Array.isArray(prev.tags)) prev.tags.forEach(add);
      if (Array.isArray(extraTags)) extraTags.slice(0, this.TAG_SHARE[source] || 6).forEach(add);
      const net = (prev && prev.net) || cleanTag(extraNet) || "";
      storeObj.items[key] = {
        ...(prev || {}),
        at: (prev && Number(prev.at) > 0) ? prev.at : Date.now(),
        net,
        tags: merged,
      };
      this.saveTags(storeObj);
    },

    readTags() {
      try {
        const raw = host.local.getItem("vera.forYouTags") || "";
        if (raw && raw === this._tagsRaw && this._tagsParsed) return this._tagsParsed;
        const d = raw ? JSON.parse(raw) : null;
        if (d && d.v === 1 && d.items && typeof d.items === "object") {
          this._tagsRaw = raw;
          this._tagsParsed = d;
          return d;
        }
      } catch (_) { /* ignore corrupt or unavailable storage */ }
      this._tagsRaw = "";
      this._tagsParsed = { v: 1, items: {} };
      return this._tagsParsed;
    },

    saveTags(storeObj) {
      if (!storeObj || !storeObj.items) return;
      const now = Date.now();
      for (const [k, v] of Object.entries(storeObj.items)) {
        if (!v || now - Number(v.at || 0) > this.TAG_CACHE_TTL) delete storeObj.items[k];
      }
      const keys = Object.keys(storeObj.items);
      if (keys.length > this.TAG_CACHE_MAX) {
        keys.sort((a, b) => (Number(storeObj.items[a].at) || 0) - (Number(storeObj.items[b].at) || 0))
          .slice(0, keys.length - this.TAG_CACHE_MAX)
          .forEach((k) => delete storeObj.items[k]);
      }
      try {
        const raw = JSON.stringify(storeObj);
        host.local.setItem("vera.forYouTags", raw);
        this._tagsRaw = raw;
        this._tagsParsed = storeObj;
      } catch (_) { /* storage full */ }
    },

    readTmdbMem() {
      try {
        const raw = host.local.getItem("vera.forYouTmdb") || "";
        if (raw && raw === this._tmdbRaw && this._tmdbParsed) return this._tmdbParsed;
        const d = raw ? JSON.parse(raw) : null;
        if (d && typeof d === "object") {
          this._tmdbRaw = raw;
          this._tmdbParsed = d;
          this._imdbToTmdb = null;
          return d;
        }
      } catch (_) { /* ignore */ }
      this._tmdbRaw = "";
      this._tmdbParsed = null;
      this._imdbToTmdb = null;
      return null;
    },

    _ensureImdbToTmdb(mem) {
      if (!mem) return null;
      if (!this._imdbToTmdb) {
        const rev = { movie: new Map(), tv: new Map() };
        if (mem.imdb && typeof mem.imdb === "object") {
          for (const [k, tt] of Object.entries(mem.imdb)) {
            if (!tt) continue;
            const slash = k.indexOf("/");
            if (slash <= 0) continue;
            const m = k.slice(0, slash), id = Number(k.slice(slash + 1));
            if ((m === "movie" || m === "tv") && Number.isInteger(id) && !rev[m].has(tt)) rev[m].set(tt, id);
          }
        }
        this._imdbToTmdb = rev;
      }
      return this._imdbToTmdb;
    },

    tmdbIdForImdb(type, imdbId) {
      if (!imdbId || typeof imdbId !== "string") return null;
      const media = type === "movie" ? "movie" : "tv";
      const mem = this.readTmdbMem();
      if (mem) {
        const hit = mem.ids && mem.ids[imdbId];
        if (Array.isArray(hit) && hit[0]) return Number(hit[0]) || null;
        const rev = this._ensureImdbToTmdb(mem);
        const fromImdb = rev && rev[media] && rev[media].get(imdbId);
        if (fromImdb) return fromImdb;
      }
      return null;
    },

    tagFor(type, tmdbId, now = Date.now()) {
      if (!tmdbId) return null;
      const media = type === "movie" ? "movie" : "tv";
      const storeObj = this.readTags();
      const e = storeObj.items[`${media}/${tmdbId}`];
      return e && now - Number(e.at || 0) <= this.TAG_CACHE_TTL ? e : null;
    },

    snapshot() {
      const tagsObj = this.readTags();
      const mem = this.readTmdbMem();
      const ttl = this.TAG_CACHE_TTL;
      const self = this;
      let rev = mem ? this._imdbToTmdb : null;
      let hasAny = false;
      for (const k in tagsObj.items) {
        if (Object.prototype.hasOwnProperty.call(tagsObj.items, k)) { hasAny = true; break; }
      }
      return {
        hasAny,
        tmdbIdForImdb(type, imdbId) {
          if (!mem || !imdbId || typeof imdbId !== "string") return null;
          const hit = mem.ids && mem.ids[imdbId];
          if (Array.isArray(hit) && hit[0]) return Number(hit[0]) || null;
          if (!rev) rev = self._ensureImdbToTmdb(mem);
          const media = type === "movie" ? "movie" : "tv";
          return (rev && rev[media] && rev[media].get(imdbId)) || null;
        },
        tagFor(type, tmdbId, now = Date.now()) {
          if (!tmdbId || !hasAny) return null;
          const media = type === "movie" ? "movie" : "tv";
          const e = tagsObj.items[`${media}/${tmdbId}`];
          return e && now - Number(e.at || 0) <= ttl ? e : null;
        },
      };
    },

    tagsForImdb(type, imdbId, now = Date.now()) {
      const id = this.tmdbIdForImdb(type, imdbId);
      return id ? this.tagFor(type, id, now) : null;
    },

    // (what the AI rankers see of a title's tags: room for every source's, REV 114)
    formatTagHint(entry, maxTags = 10) {
      if (!entry) return "";
      const bits = [];
      if (entry.net) bits.push(entry.net);
      if (Array.isArray(entry.tags) && entry.tags.length) bits.push(entry.tags.slice(0, maxTags).join(", "));
      return bits.length ? ` [${bits.join(" | ")}]` : "";
    },

    async findExtraMetaAddon(type, imdbId = "tt0000001") {
      const c = host.core();
      if (!c || typeof c.getState !== "function") return null;
      const ctx = await c.getState("ctx").catch(() => null);
      return this.extraMetaAddon(type, imdbId, ctx?.profile?.addons);
    },
    extraMetaAddon(type, imdbId, addons) {
      const servesImdb = (m) => {
        const delegated = host.addonServes(m, "meta", type, imdbId);
        if (delegated !== null && delegated !== undefined) return delegated;
        if (!m || !Array.isArray(m.resources)) return false;
        const r = m.resources.find((x) => (typeof x === "string" ? x : x && x.name) === "meta");
        if (!r) return false;
        const isFull = typeof r === "object";
        const types = isFull ? (Array.isArray(r.types) ? r.types : []) : (Array.isArray(m.types) ? m.types : []);
        if (!types.includes(type)) return false;
        const prefixes = isFull ? r.idPrefixes : m.idPrefixes;
        return !Array.isArray(prefixes) || !prefixes.length || prefixes.some((p) => typeof p === "string" && imdbId.startsWith(p));
      };
      for (const a of addons || []) {
        const m = a && a.manifest;
        if (!m || isAdultMetaRow(m) || typeof a.transportUrl !== "string" || !/^https?:\/\//i.test(a.transportUrl)) continue;
        if (/cinemeta/i.test(String(m.id || "") + " " + String(m.name || ""))) continue;
        if (!servesImdb(m)) continue;
        try {
          const u = new URL(a.transportUrl);
          if (!/^https?:$/.test(u.protocol)) continue;
          if (/\/stremio\/v1$/i.test(u.pathname.replace(/\/+$/, ""))) continue;
        } catch (_) { continue; }
        return a.transportUrl;
      }
      return null;
    },

    // A title's tags: each source gets its share first, so TMDB's many keywords can't crowd out the niche
    // genres and themes the others add (REV 114); then whatever room is left, in the same order.
    TAGS_MAX: 14,
    TAG_SHARE: { tmdb: 5, anilist: 4, tvdb: 5, addon: 3, tvmaze: 2 },
    TVDB_TAG_ORDER: ["Sub-Genre", "Setting", "Supernatural Beings", "Themes", "Relationship Types", "TV Type or Format", "Time Period"],

    get tvdbKey() {
      return tvdb.key;
    },
    set tvdbKey(fn) {
      if (typeof fn === "function") tvdb.key = fn;
    },

    get tvdbFetch() {
      return tvdb.fetch;
    },
    set tvdbFetch(fn) {
      if (typeof fn === "function") tvdb.fetch = fn;
    },

    get tvdbJwt() {
      return tvdb.jwt.bind(tvdb);
    },
    set tvdbJwt(fn) {
      if (typeof fn === "function") tvdb.jwt = fn;
    },

    // TheTVDB's genres and tags for an IMDb id (its sub-genres, settings, themes...), or null
    async tvdbTags(type, imdbId, timeout) {
      const got = await tvdb.jwt(timeout);
      if (!got) return null;
      if (got.rateLimited) return { rateLimited: true };
      const jwt = got.token;
      if (!jwt) return { failed: true };
      const sr = await tvdb.getJson(`search/remoteid/${encodeURIComponent(imdbId)}`, { token: jwt, timeoutMs: 3500, signal: timeout(3500) });
      if (sr.rateLimited) return { rateLimited: true };
      if (!sr.ok || sr.notFound) return { failed: true };
      const kind = type === "series" ? "series" : "movie";
      const hit = Array.isArray(sr.data) ? sr.data.find((h) => h && h[kind] && h[kind].id) : null;
      if (!hit) return { tags: [], net: "" };
      const er = await tvdb.getJson(`${type === "series" ? "series" : "movies"}/${hit[kind].id}/extended?short=true`, { token: jwt, timeoutMs: 4000, signal: timeout(4000) });
      if (er.rateLimited) return { rateLimited: true };
      if (!er.ok || !er.data) return { failed: true };
      const d = er.data;
      const rank = (t) => { const i = this.TVDB_TAG_ORDER.indexOf(t && t.tagName); return i < 0 ? this.TVDB_TAG_ORDER.length : i; };
      const tags = (Array.isArray(d.tags) ? d.tags : [])
        .filter((t) => t && t.name && t.tagName !== "Geographic Location")
        .sort((a, b) => rank(a) - rank(b))
        .map((t) => t.name);
      const genres = (Array.isArray(d.genres) ? d.genres : []).map((g) => g && g.name).filter(Boolean);
      const net = (d.originalNetwork && d.originalNetwork.name) || (d.latestNetwork && d.latestNetwork.name) || "";
      return { tags: [...tags, ...genres], net };
    },

    // Fetch compact thematic tags for one title from TMDB (+ optional AniList, TVDB, addon, TVmaze).
    // Never touches MDBList so background warming never burns the user's 1,000/day Reviews quota.
    async fetchTitleTags({ type, tmdbId, title, imdbId, isAnime, full = false, addonBase = null, tmdbGet = null }) {
      const media = type === "movie" ? "movie" : "tv";
      const cleanTag = (s) => String(s || "").replace(/[|\[\]\r\n]+/g, " ").replace(/\s+/g, " ").trim();
      const bySource = { tmdb: [], anilist: [], tvdb: [], addon: [], tvmaze: [] };
      // (true once TVDB answered, with tags or with none for this title: a failure leaves it to be asked again)
      let tvdbAsked = false;
      const addTag = (raw, source = "tmdb") => {
        const t = cleanTag(raw);
        if (!t || t.length < 2 || t.length > 36) return;
        bySource[source].push(t);
      };
      let net = "", netId = 0, year = "", anyOk = false, rateLimited = false;
      const creators = [], kwIds = [];
      const getter = typeof tmdbGet === "function" ? tmdbGet : ((p, q) => veraSearch.get(p, q));
      // 1. TMDB keywords + credits (director/creator) + network / production studio in one call
      const d = await getter(`${media}/${tmdbId}`, { append_to_response: "keywords,credits" }).catch((err) => {
        if (/\b429\b/.test(String((err && err.message) || ""))) rateLimited = true;
        return null;
      });
      if (d) {
        anyOk = true;
        const kw = (d.keywords && (d.keywords.keywords || d.keywords.results)) || [];
        for (const k of kw.slice(0, 8)) {
          if (k && k.name) addTag(k.name);
          // Every kept name keeps its ID (Mood's tag fit reads names and IDs together: veraGenres.matchKeyed).
          if (k && Number.isInteger(k.id) && k.id > 0) kwIds.push(k.id);
        }
        if (media === "tv" && Array.isArray(d.networks) && d.networks[0] && d.networks[0].name) {
          net = cleanTag(d.networks[0].name);
          if (Number.isInteger(d.networks[0].id)) netId = d.networks[0].id;
        } else if (Array.isArray(d.production_companies) && d.production_companies[0] && d.production_companies[0].name) {
          net = cleanTag(d.production_companies[0].name);
          if (Number.isInteger(d.production_companies[0].id)) netId = d.production_companies[0].id;
        }
        const rawDate = d.release_date || d.first_air_date || "";
        if (/^\d{4}/.test(rawDate)) year = rawDate.slice(0, 4);
        const seenCreators = new Set();
        const addCreator = (p) => {
          if (!p || !Number.isInteger(p.id) || p.id <= 0 || !p.name || seenCreators.has(p.id) || creators.length >= 2) return;
          const nm = cleanTag(p.name).slice(0, 40);
          if (!nm) return;
          seenCreators.add(p.id);
          creators.push([p.id, nm]);
        };
        if (media === "tv" && Array.isArray(d.created_by)) {
          for (const p of d.created_by) addCreator(p);
        }
        const crew = (d.credits && Array.isArray(d.credits.crew)) ? d.credits.crew : [];
        if (media === "movie") {
          for (const p of crew) if (p && p.job === "Director") addCreator(p);
        } else if (creators.length < 2) {
          for (const p of crew) if (p && (p.job === "Showrunner" || p.job === "Creator" || p.job === "Director")) addCreator(p);
        }
      }
      let imdbOk = false;
      if (full && host.hasFetch()) {
        const timeout = (ms) => (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function" ? AbortSignal.timeout(ms) : undefined);
        const readJson = (r) => {
          if (r && r.status === 429) { rateLimited = true; return null; }
          if (!r || !r.ok) return null;
          anyOk = true;
          return r.json().catch(() => null);
        };
        const extras = [];
        // 2. AniList community tags for Japanese anime via shared adapter (20/min budget & 429 cooldown)
        if (isAnime && title) {
          extras.push(anilist.query(
            "query($q:String){Media(search:$q,type:ANIME,isAdult:false){genres tags{name rank isMediaSpoiler} studios(isMain:true){nodes{name}}}}",
            { q: title },
            { timeoutMs: 3500, signal: timeout(3500) },
          ).then((res) => {
            if (res.rateLimited && !res.skipped) { rateLimited = true; return; }
            if (!res.ok) return;
            anyOk = true;
            const m = res.data && res.data.Media;
            if (!m) return;
            for (const g of (Array.isArray(m.genres) ? m.genres : []).slice(0, 3)) addTag(g, "anilist");
            for (const tg of (m.tags || []).filter((x) => x && !x.isMediaSpoiler && Number(x.rank) >= 65).slice(0, 6)) addTag(tg.name, "anilist");
            if (!net && m.studios && m.studios.nodes && m.studios.nodes[0] && m.studios.nodes[0].name) net = cleanTag(m.studios.nodes[0].name);
          }).catch(() => {}));
        }
        // 3. Installed TVDB/metadata addon (e.g. AIOMetadata) when IMDb id is known
        if (addonBase && imdbId && /^tt\d+$/.test(imdbId)) {
          const addonUrl = (() => {
            try {
              const u = new URL(addonBase);
              if (!/^https?:$/.test(u.protocol)) return null;
              const path = u.pathname.replace(/\/+$/, "");
              if (/\/stremio\/v1$/i.test(path)) return null;
              const basePath = path.replace(/\/manifest\.json$/i, "");
              u.pathname = `${basePath}/meta/${encodeURIComponent(type)}/${encodeURIComponent(imdbId)}.json`;
              u.hash = "";
              return u.href;
            } catch (_) { return null; }
          })();
          if (addonUrl) extras.push(host.fetch(addonUrl, { signal: timeout(3500) })
            .then(readJson)
            .then((j) => {
              const m = j && j.meta;
              if (!m) return;
              imdbOk = true;
              for (const t of [...(Array.isArray(m.tags) ? m.tags : []), ...(Array.isArray(m.genres) ? m.genres : [])]) addTag(t, "addon");
              if (!net && typeof m.network === "string") net = cleanTag(m.network);
            }).catch(() => {}));
        }
        // 3b. TheTVDB itself, with a TVDB key: its sub-genres, settings, themes and genres (REV 114)
        if (imdbId && /^tt\d+$/.test(imdbId) && this.tvdbKey()) {
          extras.push(this.tvdbTags(type, imdbId, timeout).then((r) => {
            if (!r || r.failed) return;
            if (r.rateLimited) { rateLimited = true; return; }
            anyOk = true;
            tvdbAsked = true;
            imdbOk = true;
            for (const t of r.tags) addTag(t, "tvdb");
            if (!net && r.net) net = cleanTag(r.net);
          }).catch(() => {}));
        }
        // 4. TVmaze for TV series (free, no key needed: Scripted/Animation/Documentary + network/genres)
        if (type === "series" && imdbId && /^tt\d+$/.test(imdbId)) {
          extras.push(host.fetch(`https://api.tvmaze.com/lookup/shows?imdb=${encodeURIComponent(imdbId)}`, { signal: timeout(3500) })
            .then(readJson)
            .then((m) => {
              if (!m) return;
              imdbOk = true;
              if (m.type && m.type !== "Scripted") addTag(m.type, "tvmaze");
              for (const g of Array.isArray(m.genres) ? m.genres : []) addTag(g, "tvmaze");
              const n = (m.network && m.network.name) || (m.webChannel && m.webChannel.name);
              if (!net && n) net = cleanTag(n);
            }).catch(() => {}));
        }
        if (extras.length) await Promise.all(extras);
      }
      if (!anyOk) return rateLimited ? { rateLimited: true } : null;
      // (each source's share first, then the rest; one of each, whatever the case)
      const tags = [], seen = new Set(), left = [];
      const take = (t) => {
        const low = t.toLowerCase();
        if (seen.has(low) || tags.length >= this.TAGS_MAX) return;
        seen.add(low);
        tags.push(t);
      };
      for (const [source, share] of Object.entries(this.TAG_SHARE)) {
        const list = bySource[source] || [];
        list.slice(0, share).forEach(take);
        left.push(...list.slice(share));
      }
      left.forEach(take);
      const validImdb = !!(full && imdbId && /^tt\d+$/.test(imdbId));
      return { at: Date.now(), net, ...(netId ? { netId } : {}), ...(year ? { year } : {}), ...(creators.length ? { creators } : {}), ...(kwIds.length ? { kwIds } : {}), tags, rateLimited, tmdb: !!d, tvdb: tvdbAsked, imdbEnriched: imdbOk, ...(validImdb && !rateLimited ? { imdbTried: imdbId } : {}) };
    },

    // Merge a newly fetched tag record into an existing cached entry without dropping structured fields
    // (creators, kwIds, netId, year, tmdb, catalog, tvdb, imdbEnriched, imdbTried).
    mergeEntry(prev, r, { full = false } = {}) {
      if (!r || typeof r !== "object") return prev || null;
      const mergedTags = [];
      const seen = new Set();
      const addT = (t) => {
        const low = String(t || "").toLowerCase();
        if (!low || seen.has(low) || mergedTags.length >= this.TAGS_MAX) return;
        seen.add(low);
        mergedTags.push(t);
      };
      (r.tags || []).forEach(addT);
      if (prev && Array.isArray(prev.tags)) prev.tags.forEach(addT);
      const mergedCreators = (Array.isArray(r.creators) && r.creators.length)
        ? r.creators
        : (prev && Array.isArray(prev.creators) && prev.creators.length ? prev.creators : null);
      const mergedKwIds = (Array.isArray(r.kwIds) && r.kwIds.length)
        ? r.kwIds
        : (prev && Array.isArray(prev.kwIds) && prev.kwIds.length ? prev.kwIds : null);
      return {
        at: r.at || Date.now(),
        net: r.net || (prev && prev.net) || "",
        tags: mergedTags,
        full: !!(full || r.full || (prev && prev.full)),
        ...(r.tmdb || (prev && prev.tmdb) ? { tmdb: 1 } : {}),
        ...(r.catalog || (prev && prev.catalog) ? { catalog: 1 } : {}),
        ...(r.netId || (prev && prev.netId) ? { netId: r.netId || prev.netId } : {}),
        ...(r.year || (prev && prev.year) ? { year: r.year || prev.year } : {}),
        ...(mergedCreators ? { creators: mergedCreators } : {}),
        ...(mergedKwIds ? { kwIds: mergedKwIds } : {}),
        ...(r.tvdb || (prev && prev.tvdb) ? { tvdb: 1 } : {}),
        ...(r.imdbEnriched || (prev && prev.imdbEnriched) ? { imdbEnriched: 1 } : {}),
        ...(r.imdbTried || (prev && prev.imdbTried) ? { imdbTried: r.imdbTried || prev.imdbTried } : {}),
      };
    },

    // Bounded deduped background warmer (concurrency 2, 600 ms pacing, 5-min cooldown + queue clear on HTTP 429).
    // Allows For You, Billboard, Moods, and More Like This to enqueue titles without dropping each other's jobs.
    warm(jobs, tmdbGet = null) {
      if (!Array.isArray(jobs) || !jobs.length) return;
      const now = Date.now();
      if (now < this.warmCooldownUntil) return;
      const storeObj = this.readTags();
      const TMDB_RETRY_BACKOFF_MS = 24 * 3600e3;
      const needsTmdb = (entry, t = Date.now()) => !!(
        entry && entry.catalog && !entry.tmdb && !entry.full
        && (!entry.tmdbTriedAt || t - Number(entry.tmdbTriedAt) > TMDB_RETRY_BACKOFF_MS)
      );
      for (const j of jobs) {
        if (!j || !j.key || !j.tmdbId) continue;
        const cur = storeObj.items[j.key];
        // Re-warm if a TVDB key was added since, if this job now supplies an imdbId for a previously pre-IMDb entry,
        // or if the entry only came from the catalog batch (so zero-AI-key users still get real TMDB `creators`).
        const wantTvdb = j.full && !!this.tvdbKey();
        const wantImdb = j.full && !!(j.imdbId && /^tt\d+$/.test(j.imdbId));
        if (cur && now - Number(cur.at || 0) <= this.TAG_CACHE_TTL && !needsTmdb(cur) && (cur.full || !j.full) && (cur.tvdb || !wantTvdb) && (cur.imdbEnriched || cur.imdbTried === j.imdbId || !wantImdb)) continue;
        const existing = this.warmQueue.get(j.key);
        if (existing) {
          if (j.full && !existing.full) existing.full = true;
          if (j.imdbId && !existing.imdbId) existing.imdbId = j.imdbId;
          if (j.title && !existing.title) existing.title = j.title;
          continue;
        }
        if (this.warmQueue.size >= this.WARM_QUEUE_MAX) break;
        this.warmQueue.set(j.key, { ...j });
      }
      if (this.warming || !this.warmQueue.size) return;
      this.warming = true;
      (async () => {
        try {
          let addons = [];
          try { const c = host.core(); addons = (c && typeof c.getState === "function" ? (await c.getState("ctx"))?.profile?.addons : null) || []; } catch (_) { /* tags still work without addons */ }
          // 1-request pre-pooled multi-DB batch enrichment via vera-catalog (covers up to 60 titles at once!).
          // Immediately merges cross-DB subgenres, tags, network & kwIds, while keeping entries without
          // TMDB credits in `warmQueue` so both zero-AI-key (`full: false`) and `full: true` jobs still
          // fetch real TMDB `[personId, name]` `creators` without ever starving or repeating `/v1/titles`.
          if (veraCatalog && typeof veraCatalog.enrichBatch === "function" && veraCatalog.enabled() && this.warmQueue.size > 0) {
            const snapBefore = this.readTags().items;
            const batchJobs = [];
            for (const [k, j] of this.warmQueue) {
              const prev = snapBefore[k];
              if (prev && prev.catalog && Date.now() - Number(prev.at || 0) <= this.TAG_CACHE_TTL) continue;
              batchJobs.push(j);
              if (batchJobs.length >= 60) break;
            }
            const catMap = batchJobs.length
              ? await veraCatalog.enrichBatch(batchJobs, { tagsMax: this.TAGS_MAX }).catch(() => null)
              : null;
            if (catMap && catMap.size > 0) {
              const latest = this.readTags();
              for (const [k, r] of catMap.entries()) {
                const prev = latest.items[k];
                const mergedTags = [];
                const seen = new Set();
                const addT = (t) => {
                  const low = String(t || "").toLowerCase();
                  if (!low || seen.has(low) || mergedTags.length >= this.TAGS_MAX) return;
                  seen.add(low);
                  mergedTags.push(t);
                };
                (r.tags || []).forEach(addT);
                if (prev && Array.isArray(prev.tags)) prev.tags.forEach(addT);
                latest.items[k] = {
                  ...(prev || {}),
                  at: r.at,
                  net: r.net || (prev && prev.net) || "",
                  tags: mergedTags,
                  full: !!(prev && prev.full),
                  catalog: 1,
                  ...(r.netId || (prev && prev.netId) ? { netId: r.netId || prev.netId } : {}),
                  ...(r.year || (prev && prev.year) ? { year: r.year || prev.year } : {}),
                  ...(r.kwIds && r.kwIds.length ? { kwIds: r.kwIds } : (prev && prev.kwIds ? { kwIds: prev.kwIds } : {})),
                };
              }
              this.saveTags(latest);
            }
          }
          let processed = 0;
          while (this.warmQueue.size > 0 && processed < 24) {
            if (Date.now() < this.warmCooldownUntil) { this.warmQueue.clear(); break; }
            const part = [];
            for (const [k, j] of this.warmQueue) {
              this.warmQueue.delete(k);
              const latestCheck = this.readTags().items[k];
              const wantTv = j.full && !!this.tvdbKey();
              const wantIm = j.full && !!(j.imdbId && /^tt\d+$/.test(j.imdbId));
              if (latestCheck && Date.now() - Number(latestCheck.at || 0) <= this.TAG_CACHE_TTL && !needsTmdb(latestCheck) && (latestCheck.full || !j.full) &&
                (latestCheck.tvdb || !wantTv) && (latestCheck.imdbEnriched || latestCheck.imdbTried === j.imdbId || !wantIm)) continue;
              part.push(j);
              if (part.length >= 2) break;
            }
            if (!part.length) continue;
            processed += part.length;
            const res = await Promise.all(part.map((j) =>
              this.fetchTitleTags({ ...j, addonBase: j.imdbId ? this.extraMetaAddon(j.type, j.imdbId, addons) : null, tmdbGet }).catch(() => null),
            ));
            let hit429 = false;
            const latest = this.readTags();
            part.forEach((j, idx) => {
              const r = res[idx];
              if (!r) {
                const prev = latest.items[j.key];
                if (prev && prev.catalog && !prev.tmdb) {
                  latest.items[j.key] = { ...prev, tmdbTriedAt: Date.now() };
                }
                return;
              }
              if (r.rateLimited) { hit429 = true; return; }
              const prev = latest.items[j.key];
              latest.items[j.key] = this.mergeEntry(prev, r, { full: !!j.full });
            });
            this.saveTags(latest);
            if (hit429) {
              this.warmCooldownUntil = Date.now() + this.WARM_COOLDOWN_MS;
              this.warmQueue.clear();
              break;
            }
            if (this.warmQueue.size > 0 && processed < 24 && typeof setTimeout === "function") {
              await new Promise((resolve) => {
                const t = setTimeout(resolve, 600);
                if (t && typeof t.unref === "function") t.unref();
              });
            }
          }
        } catch (_) { /* background best-effort */ } finally {
          this.warming = false;
        }
      })();
    },

    // Convert engaged Stremio library history + cached TMDB genres + multi-DB tags (AniList, TVmaze, AIOMetadata)
    // into equivalent watch-time seconds so genre personalization works even when Watch stats is off or new.
    // Strictly gated on libraryState() === "ok" so profile switches never leak the previous viewer's genres.
    libraryGenreSeconds(now = Date.now()) {
      if (!host.hasHistory()) return {};
      if (typeof veraSearch !== "undefined" && ((typeof veraSearch.libraryState === "function" && veraSearch.libraryState() !== "ok") || (typeof veraSearch.libraryOnItsWay === "function" && veraSearch.libraryOnItsWay()))) return {};
      const history = host.history() || [];
      if (!history.length) return {};
      const mem = this.readTmdbMem();
      const idsMap = (mem && mem.ids && typeof mem.ids === "object") ? mem.ids : {};
      const tmdbKeys = veraGenres.TMDB_GENRE_KEYS;
      const tmdbNames = veraGenres.TMDB_GENRE_NAMES;
      const DAY = 86400000;
      const out = {};
      const cur = host.viewer.current();
      const vid = cur ? cur.id : null;
      const marks = typeof veraWatch._marksRead === "function" ? veraWatch._marksRead(vid, true) : veraWatch.marks(vid);
      const tagSnap = this.snapshot();
      const hasAnyTags = tagSnap.hasAny !== false;
      for (let idx = 0; idx < history.length; idx++) {
        const item = history[idx];
        if (!item || (item.type !== "movie" && item.type !== "series")) continue;
        const id = item._id;
        if (typeof id !== "string" || id.charCodeAt(0) !== 116 || id.charCodeAt(1) !== 116 || !/^tt\d+$/.test(id)) continue;
        let baseSec = 0;
        const st = item.state;
        if (st && st.lastWatched) {
          const eng = veraWatch.engaged(item, now, marks); // (REV 122: vera/watch.js)
          if (eng <= 0) continue;
          const lwTs = Date.parse(st.lastWatched) || 0;
          const ageDays = now > lwTs ? (now - lwTs) / DAY : 0;
          baseSec = (item.type === "movie" ? 1800 : 2400) * eng * (0.5 ** (ageDays / 200));
        } else if (!item.removed && !item.temp) {
          const tsRaw = item._mtime || item._ctime || item.mtime || item.ctime;
          const ts = tsRaw ? (Date.parse(tsRaw) || 0) : 0;
          const ageDays = ts ? (now > ts ? (now - ts) / DAY : 0) : 30;
          baseSec = (item.type === "movie" ? 700 : 900) * (0.5 ** (ageDays / 200));
        }
        if (baseSec <= 0) continue;
        const meta = idsMap[id] || null;
        const gArr = meta && Array.isArray(meta[1]) ? meta[1] : null;
        const tmdbId = hasAnyTags ? ((meta && meta[0]) || tagSnap.tmdbIdForImdb(item.type, id)) : null;
        const tagEntry = tmdbId ? tagSnap.tagFor(item.type, tmdbId, now) : null;
        const hasTags = !!(tagEntry && Array.isArray(tagEntry.tags) && tagEntry.tags.length);
        if (!gArr && !hasTags) continue;
        let seen1 = null, seen2 = null, seen3 = null, seenSet = null;
        const markSeen = (k) => {
          if (seenSet) { if (seenSet.has(k)) return false; seenSet.add(k); return true; }
          if (k === seen1 || k === seen2 || k === seen3) return false;
          if (seen1 === null) { seen1 = k; return true; }
          if (seen2 === null) { seen2 = k; return true; }
          if (seen3 === null) { seen3 = k; return true; }
          seenSet = new Set([seen1, seen2, seen3, k]);
          return true;
        };
        if (gArr) {
          for (let j = 0; j < gArr.length; j++) {
            const gId = gArr[j];
            const k = tmdbKeys
              ? (Object.prototype.hasOwnProperty.call(tmdbKeys, gId) ? tmdbKeys[gId] : null)
              : veraGenres.genreKey(tmdbNames[gId]);
            if (k && markSeen(k)) out[k] = (out[k] || 0) + baseSec;
          }
        }
        if (hasTags) {
          let extraAdded = 0;
          const extraSec = baseSec * 0.35;
          const tags = tagEntry.tags;
          for (let j = 0; j < tags.length; j++) {
            if (extraAdded >= 2) break;
            const k = veraGenres.genreKey(tags[j]);
            if (k && markSeen(k)) {
              out[k] = (out[k] || 0) + extraSec;
              extraAdded++;
            }
          }
        }
      }
      return out;
    },
  };
}
