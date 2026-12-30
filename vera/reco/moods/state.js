// Vera: Mood v2 state persistence, CRUD, pins, favorites, description-search consent, and seed search (extracted from moods.js).
import { resolveHost, isAdultMetaRow } from "../host.js";
import { tmdbImageUrl } from "../providers/tmdb-img.js";
import { MOOD_CUSTOM_CAP, MOOD_MANUAL_DEFAULTS, moodManualKeysFrom } from "./catalog.js";

export function createMoodState(deps = {}) {
  const host = resolveHost(deps.host);
  const veraSearch = deps.search;
  const veraRecs = deps.recs;
  const veraAi = deps.ai;
  const veraCatalog = deps.catalog;
  const veraVectors = deps.vectors;
  const sources = deps.sources;

  const withDeadline = (promise, deadlineMs, fallback = null) => {
    const rem = Math.max(0, Number(deadlineMs) - Date.now());
    let timer = null;
    return Promise.race([
      Promise.resolve(promise).catch(() => fallback),
      new Promise((resolve) => { timer = setTimeout(() => resolve(fallback), rem); }),
    ]).finally(() => { if (timer) clearTimeout(timer); });
  };

  return {
    _isKidsNow() {
      return host.viewer.isKids();
    },

    _adultContentOn() {
      return !this._isKidsNow() && typeof host.viewer.allowAdult === "function" && host.viewer.allowAdult() === true;
    },

    // Per-profile 18+ opt-in. Kids profiles can't turn it on; any change drops every Mood's cached rows.
    setAdultContent(on) {
      const yes = on === true;
      if (yes && this._isKidsNow()) return this.moodsState();
      if (typeof host.viewer.setAllowAdult !== "function" || host.viewer.setAllowAdult(yes) !== true) return this.moodsState();
      const cur = host.viewer.current();
      const ids = new Set(this.moodPools ? [...this.moodPools.values()].map((st) => st && st.mood && st.mood.id).filter(Boolean) : []);
      try { for (const m of this.readMoodsRaw().custom || []) if (m && m.id) ids.add(m.id); } catch (_) { /* no stored moods */ }
      for (const id of ids) this._invalidateMoodCaches(id);
      if (typeof veraAi !== "undefined" && veraAi && typeof veraAi.readStore === "function") {
        // (built-in Moods too: drop every row cached for this viewer)
        const prefix = `${(cur && cur.id) || "anon"}:${(cur && cur.stremioId) || ""}:`;
        const cache = veraAi.readStore("vera.moodRowCache", 1);
        let changed = false;
        for (const k of Object.keys(cache.items || {})) {
          if (k.startsWith(prefix)) { delete cache.items[k]; changed = true; }
        }
        if (changed) veraAi.writeStore("vera.moodRowCache", cache, this.MOOD_ROW_MAX, this.MOOD_ROW_TTL);
        if (typeof veraAi.clearBillboardCache === "function") {
          veraAi.clearBillboardCache(cur && cur.id, "*");
        }
      }
      if (host.local && typeof host.local.removeItem === "function") host.local.removeItem("dxbi.forYou");
      const h = typeof host.hero === "function" ? host.hero() : null;
      if (h && typeof h.reset === "function") h.reset();
      if (veraCatalog && typeof veraCatalog.forgetMoodSearches === "function") veraCatalog.forgetMoodSearches();
      if (veraSearch && typeof veraSearch.invalidateAudienceCaches === "function") veraSearch.invalidateAudienceCaches(cur && cur.id);
      return this.moodsState();
    },

    _kidsAgeNow() {
      const cur = host.viewer.current();
      return host.viewer.kidsAge() || (cur && cur.kids ? 1 : 0);
    },

    normalizePinEntry(entry) {
      if (typeof entry === "string" && entry.trim()) {
        return { id: entry.trim(), type: null, sort: "popular" };
      }
      if (entry && typeof entry === "object" && typeof entry.id === "string" && entry.id.trim()) {
        const t = entry.type === "all" || entry.type === "movie" || entry.type === "series" ? entry.type : null;
        const s = entry.sort === "newest" || entry.sort === "rated" ? entry.sort : "popular";
        return { id: entry.id.trim(), type: t, sort: s };
      }
      return null;
    },

    dedupePins(list, max = 8) {
      const out = [], seen = new Set();
      for (const raw of Array.isArray(list) ? list : []) {
        const p = this.normalizePinEntry(raw);
        if (!p || seen.has(p.id)) continue;
        seen.add(p.id);
        out.push(p);
        if (out.length >= max) break;
      }
      return out;
    },

    safeMoodColor(v, fallback = "#9ad5ca") {
      return typeof v === "string" && /^#[0-9a-f]{3,8}$/i.test(v.trim()) ? v.trim() : fallback;
    },

    sanitizeCustomMood(m) {
      if (!m || typeof m !== "object") return m;
      const out = { ...m };
      if ("color" in out) out.color = this.safeMoodColor(out.color, "#9ad5ca");
      if ("light" in out) out.light = this.safeMoodColor(out.light, out.color || "#9ad5ca");
      return out;
    },

    readMoodsRaw() {
      const key = host.viewer.key("veraMoods");
      const raw = key ? host.storage.get(key, null) : null;
      const custom = Array.isArray(raw && raw.custom)
        ? raw.custom.filter((m) => m && typeof m.id === "string" && m.name).slice(0, MOOD_CUSTOM_CAP).map((m) => this.sanitizeCustomMood(m))
        : [];
      const favorites = Array.isArray(raw && raw.favorites) ? [...new Set(raw.favorites.filter((x) => typeof x === "string"))] : [];
      const pinnedHome = this.dedupePins(raw && raw.pinnedHome, 8);
      return { v: 1, custom, favorites, pinnedHome };
    },

    saveMoodsRaw(st) {
      const key = host.viewer.key("veraMoods");
      if (!key) return;
      host.storage.set(key, {
        v: 1,
        custom: Array.isArray(st.custom) ? st.custom.slice(0, MOOD_CUSTOM_CAP).map((m) => this.sanitizeCustomMood(m)) : [],
        favorites: Array.isArray(st.favorites) ? [...new Set(st.favorites)] : [],
        pinnedHome: this.dedupePins(st.pinnedHome, 8),
      });
    },

    moodById(id, st = this.readMoodsRaw(), kids = false) {
      if (!id) return null;
      const c = (st.custom || []).find((m) => m.id === id);
      if (c) return kids && !c.kidsSafe ? null : c;
      const b = this.BUILTIN_MOODS.find((m) => m.id === id);
      if (!b) return null;
      if (kids && !b.kidsSafe) return null;
      if (!kids && b.kidsOnly) return null;
      return b;
    },

    moodSupportsMovies(m, kids = false) {
      return !!m && (!sources || sources.moodToLenses(m, { type: "movie" }, kids).length > 0);
    },

    moodTypes(m, kids = false) {
      const movies = this.moodSupportsMovies(m, kids);
      const series = this.moodSupportsSeries(m, kids);
      if (movies && series) return ["all", "movie", "series"];
      return movies ? ["movie"] : series ? ["series"] : [];
    },

    moodSupportsSeries(m, kids = false) {
      if (!m) return false;
      if (sources) {
        return sources.moodToLenses(m, { type: "series" }, kids).length > 0;
      }
      const probe = {
        ...veraSearch.defaults(),
        type: "all",
        genres: m.genres ? { ...m.genres } : {},
        anyGenres: Array.isArray(m.anyGenres) ? [...m.anyGenres] : undefined,
      };
      return veraSearch.sides(probe)[1] !== null;
    },

    _descriptionConsent() {
      const key = host.viewer.key("moodSearch");
      return !!key && host.storage.get(key, false) === true;
    },

    /** Whether this Mood's description may be searched for, in this order, by the viewer using Vera now. */
    _describes(mood, eff = null) {
      if (!veraVectors || !mood) return false;
      const sort = (eff && eff.sort) || "popular";
      return veraVectors.maySend({
        switchOn: this._descriptionSwitch(),
        custom: mood.custom,
        consented: this._descriptionConsent(),
        kids: !!(eff && eff.kids) || this._isKidsNow() || !!mood.kidsSafe,
        defaultSort: sort === "popular" && !(eff && eff.reverse),
        hasText: !!veraVectors.text(mood.line),
      });
    },

    /** What a description search was asked for: an edit, another profile or a consent taken back changes it. */
    _descriptionKey(mood) {
      const cur = host.viewer.current();
      const now = this.moodById(mood.id);
      const epoch = veraCatalog?.moodSearchEpoch?.();
      return JSON.stringify([epoch, cur && cur.id, (cur && cur.stremioId) || null, mood.id, now ? now.line : null, now ? now.updatedAt : null, this._describes(mood)]);
    },

    setMoodSearchConsent(on) {
      const yes = on === true;
      if (yes && (this._isKidsNow() || !this._descriptionSwitch())) return this.moodsState();
      const key = host.viewer.key("moodSearch");
      if (key) host.storage.set(key, yes);
      if (!yes && veraCatalog && typeof veraCatalog.forgetMoodSearches === "function") veraCatalog.forgetMoodSearches();
      return this.moodsState();
    },

    moodRecipeSig(mood, eff = null) {
      if (sources) {
        const kidsEff = !!(eff && eff.kids) || this._isKidsNow();
        const withAdult = { ...(eff || {}), includeAdult: sources.effectiveIncludeAdult(mood, kidsEff, this._adultContentOn()) };
        return sources.moodRecipeSig(mood, this._describes(mood, eff) ? { ...withAdult, descriptionSearch: true } : withAdult);
      }
      return JSON.stringify({ id: mood && mood.id, u: mood && mood.updatedAt });
    },

    moodToFilter(m, overrideType = null, overrideSort = null, rankForYou = false, kids = false) {
      const effKids = sources ? sources.effectiveKids(m, kids) : !!(kids || (m && m.custom && m.kidsSafe));
      let type = overrideType || (m.type === "movie" || m.type === "series" ? m.type : "all");
      const types = this.moodTypes(m, effKids);
      if (!types.includes(type)) type = types[0] || type;
      const sort = overrideSort === "newest" || overrideSort === "rated" || overrideSort === "az" ? overrideSort : "popular";
      const sig = this.moodRecipeSig(m, { type, sort, kids: effKids, mood: { rankForYou } });
      const moodMeta = {
        id: m.id,
        name: m.name,
        line: m.line || m.name,
        light: m.light || "#9ad5ca",
        custom: !!m.custom,
        kidsSafe: !!m.kidsSafe,
        ...(m.kidsOnly ? { kidsOnly: true } : {}),
        recipeSig: sig,
      };
      if (rankForYou) moodMeta.rankForYou = true;
      if (Array.isArray(m.subgenres) && m.subgenres.length) moodMeta.subgenres = [...m.subgenres];
      if (Array.isArray(m.seeds) && m.seeds.length) moodMeta.seeds = m.seeds.map((s) => ({ ...s }));
      if (m.avoid) moodMeta.avoid = m.avoid;

      const adultIds = new Set([27, 53, 80, 10752, 10749]);
      const rawGenres = m.genres ? { ...m.genres } : {};
      if (effKids) {
        for (const gid of Object.keys(rawGenres)) {
          if (rawGenres[gid] > 0 && adultIds.has(Number(gid))) delete rawGenres[gid];
        }
      }
      const base = {
        genres: rawGenres,
        rating: Number(m.rating) || 0,
        sort,
        mood: moodMeta,
      };
      if (Array.isArray(m.anyGenres) && m.anyGenres.length) {
        const cleaned = effKids ? m.anyGenres.filter((gid) => !adultIds.has(Number(gid))) : [...m.anyGenres];
        if (cleaned.length) base.anyGenres = cleaned;
      }
      if (Array.isArray(m.tvGenres) && m.tvGenres.length) base.tvGenres = [...m.tvGenres];
      if (Array.isArray(m.excludeGenres) && m.excludeGenres.length) base.excludeGenres = [...m.excludeGenres];
      if (Array.isArray(m.keywords) && m.keywords.length) base.keywords = [...m.keywords];
      if (Array.isArray(m.tvKeywords) && m.tvKeywords.length) base.tvKeywords = [...m.tvKeywords];
      if (m.keepTvKeywords) base.keepTvKeywords = true;
      if (Array.isArray(m.excludeKeywords) && m.excludeKeywords.length) base.excludeKeywords = [...m.excludeKeywords];
      if (Array.isArray(m.subgenres) && m.subgenres.length) base.subgenres = [...m.subgenres];
      if (m.anilist && typeof m.anilist === "object") base.anilist = m.anilist;
      if (Array.isArray(m.seeds) && m.seeds.length) base.seeds = m.seeds.map((s) => ({ ...s }));
      if (Array.isArray(m.languages) && m.languages.length) base.languages = [...m.languages];
      if (Array.isArray(m.decades) && m.decades.length) base.decades = [...m.decades];
      if (m.length && m.length !== "any") base.length = m.length;
      if (m.obscurity && m.obscurity !== "any") base.obscurity = m.obscurity;
      if (m.maxVotes || m.obscurity === "gems") base.maxVotes = m.maxVotes || 2500;
      if (m.minAgeDays > 0) base.minAgeDays = m.minAgeDays;
      if (Array.isArray(m.companies) && m.companies.length) base.companies = [...m.companies];
      if (Array.isArray(m.networks) && m.networks.length) base.networks = [...m.networks];
      if (m.avoid) base.avoid = m.avoid;
      if (Array.isArray(m.lenses) && m.lenses.length) base.lenses = m.lenses;
      if (m.includeAdult && !effKids) { moodMeta.includeAdult = true; base.includeAdult = true; }
      return {
        ...veraSearch.defaults(),
        type,
        sort,
        preset: m.name,
        base,
      };
    },

    // Zero-network dynamic starter prompt chips combining time-of-day + viewer's non-dismissed taste clusters.
    moodSuggestions(kids = this._isKidsNow()) {
      const hr = new Date().getHours();
      if (kids) {
        return [
          { label: "Magical animals", prompt: "Magical animals and talking creatures, nothing scary" },
          { label: "Cozy anime", prompt: "Cozy iyashikei anime adventure, warm and gentle" },
          { label: "Quick laugh", prompt: "Funny quick watch under 90 minutes for family" },
          { label: "Space adventure", prompt: "Fun space exploration and friendly robots" },
        ];
      }
      const out = [];
      if (hr >= 22 || hr < 5) {
        out.push({ label: "Rainy neo-noir", prompt: "Rainy night neo-noir, slow burn, no gore" });
        out.push({ label: "Quick weird sci-fi", prompt: "Mind-bending sci-fi under 90 minutes, hidden gems" });
      } else if (hr < 12) {
        out.push({ label: "Cozy slice of life", prompt: "Warm slice of life comfort watch, no horror" });
        out.push({ label: "Quick coffee watch", prompt: "Clever comedy under 90 minutes, high rating" });
      } else {
        out.push({ label: "Korean thriller", prompt: "Korean revenge thriller, high tension, no comedy" });
        out.push({ label: "Cozy 90s mystery", prompt: "Cozy 90s whodunit mystery, no gore" });
      }
      let addedTaste = false;
      try {
        const cur = host.viewer.current();
        const taste = veraRecs && typeof veraRecs.tasteSnapshot === "function" ? veraRecs.tasteSnapshot(cur ? cur.id : null) : null;
        const topG = taste && Array.isArray(taste.topGenreIds) ? taste.topGenreIds : [];
        if (topG.includes(16)) {
          out.push({ label: "Chill anime gems", prompt: "Underrated slice of life iyashikei anime, warm" });
          addedTaste = true;
        } else if (topG.includes(878)) {
          out.push({ label: "Slow-burn sci-fi", prompt: "Atmospheric slow-burn sci-fi mystery, indie hidden gems" });
          addedTaste = true;
        } else if (topG.includes(80) || topG.includes(9648)) {
          out.push({ label: "Clever whodunit", prompt: "Locked-room whodunit mystery with sharp twists" });
          addedTaste = true;
        }
      } catch (_) { /* optional */ }
      if (!addedTaste) {
        out.push({ label: "Slow-burn sci-fi", prompt: "Slow-burn sci-fi mystery, acclaimed, no slapstick" });
      }
      if (out.length < 4) {
        out.push({ label: "A24 hidden gems", prompt: "A24 indie hidden gems, atmospheric and smart" });
      }
      return out.slice(0, 4);
    },

    moodsState() {
      const cur = host.viewer.current();
      const kids = this._isKidsNow();
      const st = this.readMoodsRaw();
      const custom = kids ? st.custom.filter((m) => m.kidsSafe) : st.custom;
      const builtins = this.BUILTIN_MOODS
        .filter((b) => (kids ? b.kidsSafe : !b.kidsOnly))
        .map((b) => ({
          id: b.id,
          name: b.name,
          line: b.line,
          icon: b.icon,
          light: b.light,
          ground: b.ground,
          type: b.type || "all",
          supportsSeries: this.moodSupportsSeries(b, kids),
          supportsMovies: this.moodSupportsMovies(b, kids),
          kidsSafe: !!b.kidsSafe,
          ...(b.kidsOnly ? { kidsOnly: true } : {}),
          custom: false,
          recipeSig: this.moodRecipeSig(b, { kids }),
        }));
      const validIds = new Set([
        ...custom.map((m) => m.id),
        ...builtins.map((b) => b.id),
      ]);
      const activePins = st.pinnedHome.filter((p) => validIds.has(p.id)).slice(0, 4);
      const pinnedConfig = {};
      for (const p of activePins) pinnedConfig[p.id] = { type: p.type, sort: p.sort };
      return {
        viewer: cur ? cur.id : null,
        builtins,
        custom: custom.map((m) => ({
          ...m,
          supportsSeries: this.moodSupportsSeries(m, kids),
          supportsMovies: this.moodSupportsMovies(m, kids),
          recipeSig: this.moodRecipeSig(m, { kids }),
        })),
        favorites: st.favorites.filter((id) => validIds.has(id)),
        pinnedHome: activePins.map((p) => p.id),
        pinnedConfig,
        suggestions: this.moodSuggestions(kids),
        descriptionSearch: { available: !kids && this._descriptionSwitch(), on: !kids && this._descriptionSwitch() && this._descriptionConsent() },
        adultContent: { available: !kids, on: !kids && this._adultContentOn() },
        aiEnabled: typeof veraAi !== "undefined" && typeof veraAi.enabled === "function" && veraAi.enabled(),
      };
    },

    unhideHomeRow(rowKey) {
      if (!rowKey) return;
      const vid = host.viewer.current()?.id;
      if (!vid) return;
      const lk = `homeLayout:${vid}`;
      const layout = host.storage.get(lk, null);
      if (!layout || !Array.isArray(layout.hidden) || !layout.hidden.includes(rowKey)) return;
      const next = {
        ...layout,
        order: Array.isArray(layout.order) ? layout.order : [],
        hidden: layout.hidden.filter((k) => k !== rowKey),
        names: layout.names && typeof layout.names === "object" && !Array.isArray(layout.names) ? layout.names : {},
      };
      host.saveHomeLayout(vid, next);
    },

    // Search TMDB for seed anchor titles ("Like these titles" picker).
    async searchMoodSeeds(query, kids = this._isKidsNow()) {
      const q = String(query || "").trim();
      if (q.length < 2 || !veraSearch || typeof veraSearch.get !== "function" || !host.apiKey("tmdbKey")) {
        return { items: [] };
      }
      const effKids = !!(kids || this._isKidsNow());
      const allowAdult = !effKids && this._adultContentOn();
      const res = await veraSearch.get("search/multi", { query: q, include_adult: allowAdult, page: 1 }).catch(() => null);
      const raw = Array.isArray(res && res.results) ? res.results : [];
      const picked = [];
      for (const t of raw) {
        if (!t || !t.id || (t.media_type !== "movie" && t.media_type !== "tv") || (isAdultMetaRow(t) && !allowAdult)) continue;
        const gids = Array.isArray(t.genre_ids) ? t.genre_ids.map(Number) : [];
        if (effKids && sources && gids.some((g) => sources.isKidsBanned(t.media_type, g))) continue;
        picked.push({ t, media: t.media_type, gids });
        if (picked.length >= 6) break;
      }
      const deadline = Date.now() + 3000;
      const valid = () => Date.now() < deadline;
      const resolved = await Promise.all(picked.map(async ({ t, media, gids }) => {
        const imdbId = await veraSearch.imdb(media, t.id, valid).catch(() => null);
        if (!imdbId) return null;
        return {
          id: imdbId,
          tmdbId: Number(t.id),
          media,
          type: media === "movie" ? "movie" : "series",
          name: String(t.title || t.name || ""),
          title: String(t.title || t.name || ""),
          year: String(t.release_date || t.first_air_date || "").slice(0, 4),
          poster: tmdbImageUrl(t.poster_path, "w185"),
          genreIds: gids.slice(0, 5),
          ...(isAdultMetaRow(t) ? { adult: true } : {}),
        };
      }));
      const allowNow = allowAdult && this._adultContentOn();
      return { items: resolved.filter((t) => t && (allowNow || !t.adult)) };
    },

    async _resolvePromptSeeds(queries, kids = false, deadline = Date.now() + 2500) {
      if (!Array.isArray(queries) || !queries.length || !veraSearch || typeof veraSearch.get !== "function" || !host.apiKey("tmdbKey")) return [];
      const out = [];
      const allowAdult = !kids && this._adultContentOn();
      for (const q of queries.slice(0, 2)) {
        if (Date.now() >= deadline - 200) break;
        const r = await withDeadline(veraSearch.get("search/multi", { query: q, include_adult: allowAdult, page: 1 }), deadline, null);
        const hits = Array.isArray(r && r.results) ? r.results : [];
        const best = hits.find((t) => {
          if (!t || !t.id || (t.media_type !== "movie" && t.media_type !== "tv") || (isAdultMetaRow(t) && !allowAdult)) return false;
          const gids = Array.isArray(t.genre_ids) ? t.genre_ids.map(Number).filter((n) => Number.isInteger(n) && n > 0) : [];
          if (kids) {
            if (!gids.length) return false;
            if (sources && gids.some((g) => sources.isKidsBanned(t.media_type, g))) return false;
          }
          return true;
        });
        if (best) {
          if (kids && host.hasKeep()) {
            const imdbId = await withDeadline(veraSearch.imdb(best.media_type, best.id, () => Date.now() < deadline), deadline, null);
            if (!imdbId) continue;
            const kept = await withDeadline(host.keep([{ id: imdbId, type: best.media_type === "movie" ? "movie" : "series", name: String(best.title || best.name || q) }]), deadline, null);
            if (!Array.isArray(kept) || !kept.length) continue;
          }
          out.push({
            id: Number(best.id),
            media: best.media_type,
            title: String(best.title || best.name || q).slice(0, 60),
            genreIds: Array.isArray(best.genre_ids) ? best.genre_ids.map(Number).filter((n) => Number.isInteger(n) && n > 0).slice(0, 5) : [],
            year: String(best.release_date || best.first_air_date || "").slice(0, 4),
            ...(isAdultMetaRow(best) ? { adult: true } : {}),
          });
        }
      }
      return allowAdult && this._adultContentOn() ? out : out.filter((t) => !t.adult);
    },

    _invalidateMoodCaches(moodId) {
      this.clearMoodRowCache(moodId);
      for (const [k, st] of this.moodPools) {
        if (st && st.mood && st.mood.id === moodId) {
          st.aborted = true;
          this.moodPools.delete(k);
        }
      }
    },

    async createCustomMood(prompt, name = "", type = "all", kids = false, opts = null) {
      const cur = host.viewer.current();
      const vid = cur ? cur.id : null;
      const sid = (cur && cur.stremioId) || null;
      const isKids = !!(kids || this._isKidsNow());
      const overrides = opts && typeof opts === "object" ? opts : null;
      const hasTmdb = !!host.apiKey("tmdbKey");
      const built = typeof veraAi !== "undefined" && typeof veraAi.buildCustomMood === "function"
        ? await veraAi.buildCustomMood(prompt, {
          name,
          type,
          kids: isKids,
          overrides,
          resolveKeywords: sources && hasTmdb ? (terms, dl) => sources.resolveTmdbKeywords(terms, dl) : null,
          resolveSeeds: hasTmdb ? (qs, k, dl) => this._resolvePromptSeeds(qs, k, dl) : null,
        })
        : null;
      if (!built) throw new Error("Could not create mood");
      const nowCur = host.viewer.current();
      if (nowCur) {
        if (vid && nowCur.id !== vid) return { ok: false, reason: "profile changed" };
        if ((nowCur.stremioId || null) !== sid) return { ok: false, reason: "profile changed" };
      }
      const now = Date.now();
      const effIncludeAdult = !isKids && !built.kidsSafe && !!(overrides && overrides.includeAdult === true);
      const mood = {
        ...built,
        includeAdult: effIncludeAdult,
        manualKeys: moodManualKeysFrom(overrides),
        id: `custom_${now.toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
        createdAt: now,
        updatedAt: now,
      };
      const st = this.readMoodsRaw();
      st.custom = [mood, ...st.custom];
      const pinnedIds = new Set(st.pinnedHome.map((p) => p.id));
      while (st.custom.length > MOOD_CUSTOM_CAP) {
        const dropIdx = st.custom.findLastIndex((m) => m.id !== mood.id && !pinnedIds.has(m.id) && !st.favorites.includes(m.id));
        const fallbackIdx = st.custom.findLastIndex((m) => m.id !== mood.id);
        const gone = st.custom.splice(dropIdx >= 0 ? dropIdx : fallbackIdx, 1)[0];
        if (gone) {
          st.favorites = st.favorites.filter((id) => id !== gone.id);
          st.pinnedHome = st.pinnedHome.filter((p) => p.id !== gone.id);
          pinnedIds.delete(gone.id);
          this._invalidateMoodCaches(gone.id);
        }
      }
      this.saveMoodsRaw(st);
      return { ok: true, mood, state: this.moodsState() };
    },

    // Edit an existing custom mood in place (preserves id, createdAt, favorites, pinnedHome; never downgrades kidsSafe).
    async updateCustomMood(id, patch = {}) {
      if (!id || !patch || typeof patch !== "object") return { ok: false, reason: "invalid mood", state: this.moodsState() };
      const cur = host.viewer.current();
      const vid = cur ? cur.id : null;
      const sid = (cur && cur.stremioId) || null;
      const currentKids = this._isKidsNow();
      const st = this.readMoodsRaw();
      const idx = st.custom.findIndex((m) => m.id === id);
      if (idx < 0) return { ok: false, reason: "not found", state: this.moodsState() };
      const existing = st.custom[idx];
      if (currentKids && !existing.kidsSafe) return { ok: false, reason: "restricted", state: this.moodsState() };

      const effKids = !!(existing.kidsSafe || currentKids);
      const nextPrompt = typeof patch.prompt === "string" ? patch.prompt : (typeof patch.line === "string" ? patch.line : existing.line);
      const nextName = typeof patch.name === "string" ? patch.name : existing.name;
      const nextType = patch.type === "movie" || patch.type === "series" || patch.type === "all" ? patch.type : (existing.type || "all");
      const promptChanged = typeof nextPrompt === "string" && nextPrompt.trim() !== String(existing.line || "").trim();

      const expectedUpdatedAt = Number(existing.updatedAt || 0);
      if (patch.baseUpdatedAt !== undefined && Number(patch.baseUpdatedAt) !== expectedUpdatedAt) {
        return { ok: false, reason: "conflict", state: this.moodsState() };
      }
      const overrides = {};
      const preserveKeys = ["includeAdult", "genres", "keepTvKeywords", "anyGenres", "tvGenres", "excludeGenres", "keywords", "tvKeywords", "excludeKeywords", "subgenres", "anilist", "seeds", "languages", "decades", "rating", "length", "obscurity", "companies", "networks", "avoid", "icon", "palette"];
      for (const k of ["name", "type", ...preserveKeys]) {
        if (patch[k] !== undefined) overrides[k] = patch[k];
      }
      const doRebuild = !!(patch.rebuild || promptChanged);
      const previousManual = Array.isArray(existing.manualKeys) ? existing.manualKeys.filter((key) => Object.hasOwn(MOOD_MANUAL_DEFAULTS, key))
        : (existing.seeds?.length ? ["seeds"] : []);
      const manualKeys = [...new Set([...previousManual, ...moodManualKeysFrom(patch)])];
      if (doRebuild) {
        const keep = new Set([...previousManual, ...(existing.palette ? ["palette"] : [])]);
        for (const key of keep) {
          if (overrides[key] === undefined) overrides[key] = existing[key] ?? MOOD_MANUAL_DEFAULTS[key];
        }
      }

      const hasTmdb = !!host.apiKey("tmdbKey");
      let normalized;
      if (doRebuild && typeof veraAi !== "undefined" && typeof veraAi.buildCustomMood === "function") {
        normalized = await veraAi.buildCustomMood(nextPrompt, {
          name: nextName,
          type: nextType,
          kids: effKids,
          overrides,
          resolveKeywords: sources && hasTmdb ? (terms, dl) => sources.resolveTmdbKeywords(terms, dl) : null,
          resolveSeeds: hasTmdb ? (qs, k, dl) => this._resolvePromptSeeds(qs, k, dl) : null,
        });
      } else if (typeof veraAi !== "undefined" && typeof veraAi.normalizeCustomMood === "function") {
        normalized = veraAi.normalizeCustomMood({ ...existing, ...overrides }, nextPrompt, {
          name: nextName,
          type: nextType,
          kids: effKids,
          overrides,
        });
      } else {
        normalized = { ...existing, ...overrides, name: nextName, line: nextPrompt, type: nextType, kidsSafe: effKids, custom: true };
      }

      const nowCur = host.viewer.current();
      if (nowCur) {
        if (vid && nowCur.id !== vid) return { ok: false, reason: "profile changed" };
        if ((nowCur.stremioId || null) !== sid) return { ok: false, reason: "profile changed" };
      }

      const freshSt = this.readMoodsRaw();
      const freshIdx = freshSt.custom.findIndex((m) => m.id === id);
      if (freshIdx < 0) return { ok: false, reason: "not found", state: this.moodsState() };
      const freshRev = Number(freshSt.custom[freshIdx].updatedAt || 0);
      if (freshRev !== expectedUpdatedAt) return { ok: false, reason: "conflict", state: this.moodsState() };
      const updated = {
        ...normalized,
        manualKeys,
        id: existing.id,
        custom: true,
        kidsSafe: effKids,
        includeAdult: !effKids && (patch.includeAdult !== undefined ? patch.includeAdult === true : existing.includeAdult === true),
        createdAt: existing.createdAt || Date.now(),
        updatedAt: Math.max(Date.now(), expectedUpdatedAt + 1),
      };
      freshSt.custom[freshIdx] = updated;
      this.saveMoodsRaw(freshSt);
      this._invalidateMoodCaches(id);
      return { ok: true, mood: updated, state: this.moodsState() };
    },

    toggleMoodFavorite(id) {
      const kids = this._isKidsNow();
      const st = this.readMoodsRaw();
      if (!this.moodById(id, st, kids)) return { ok: false, state: this.moodsState() };
      const idx = st.favorites.indexOf(id);
      let favorited = false;
      if (idx >= 0) st.favorites.splice(idx, 1);
      else { st.favorites.unshift(id); favorited = true; }
      this.saveMoodsRaw(st);
      return { ok: true, favorited, state: this.moodsState() };
    },

    toggleMoodPin(id, opts = null) {
      const kids = this._isKidsNow();
      const st = this.readMoodsRaw();
      const mood = this.moodById(id, st, kids);
      if (!mood) return { ok: false, state: this.moodsState() };
      const idx = st.pinnedHome.findIndex((p) => p.id === id);
      const types = this.moodTypes(mood, kids);
      const hasOpts = opts && typeof opts === "object";
      if (!hasOpts) {
        if (idx >= 0) {
          st.pinnedHome.splice(idx, 1);
          this.saveMoodsRaw(st);
          return { ok: true, pinned: false, state: this.moodsState() };
        }
        const activePins = st.pinnedHome.filter((p) => !!this.moodById(p.id, st, kids));
        if (activePins.length >= 4) return { ok: false, reason: "limit", max: 4, state: this.moodsState() };
        st.pinnedHome.push({ id, type: types.length === 1 ? types[0] : null, sort: "popular" });
        this.saveMoodsRaw(st);
        this.unhideHomeRow("vera:mood:" + id);
        return { ok: true, pinned: true, state: this.moodsState() };
      }
      let nextType = opts.type === "all" || opts.type === "movie" || opts.type === "series" ? opts.type : null;
      if (types.length && !types.includes(nextType)) nextType = types.length === 1 ? types[0] : null;
      const nextSort = opts.sort === "newest" || opts.sort === "rated" ? opts.sort : "popular";
      if (idx >= 0) {
        st.pinnedHome[idx] = { id, type: nextType, sort: nextSort };
        this.saveMoodsRaw(st);
        this.clearMoodRowCache(id);
        this.unhideHomeRow("vera:mood:" + id);
        return { ok: true, pinned: true, updated: true, state: this.moodsState() };
      }
      if (opts.updateOnly) return { ok: false, state: this.moodsState() };
      const activePins = st.pinnedHome.filter((p) => !!this.moodById(p.id, st, kids));
      if (activePins.length >= 4) return { ok: false, reason: "limit", max: 4, state: this.moodsState() };
      st.pinnedHome.push({ id, type: nextType, sort: nextSort });
      this.saveMoodsRaw(st);
      this.clearMoodRowCache(id);
      this.unhideHomeRow("vera:mood:" + id);
      return { ok: true, pinned: true, state: this.moodsState() };
    },

    clearMoodRowCache(moodId) {
      if (typeof veraAi === "undefined" || !moodId) return;
      const cur = host.viewer.current();
      const prefix = `${(cur && cur.id) || "anon"}:${(cur && cur.stremioId) || ""}:${moodId}:`;
      const cache = veraAi.readStore("vera.moodRowCache", 1);
      let changed = false;
      for (const k of Object.keys(cache.items)) {
        if (k.startsWith(prefix)) { delete cache.items[k]; changed = true; }
      }
      if (changed) veraAi.writeStore("vera.moodRowCache", cache, this.MOOD_ROW_MAX, this.MOOD_ROW_TTL);
    },

    deleteCustomMood(id) {
      const cur = host.viewer.current();
      const st = this.readMoodsRaw();
      const customIndex = st.custom.findIndex((m) => m.id === id);
      if (customIndex < 0) return { ok: false, state: this.moodsState() };
      const [mood] = st.custom.splice(customIndex, 1);
      const favIndex = st.favorites.indexOf(id);
      if (favIndex >= 0) st.favorites.splice(favIndex, 1);
      const pinIndex = st.pinnedHome.findIndex((p) => p.id === id);
      const pinEntry = pinIndex >= 0 ? st.pinnedHome.splice(pinIndex, 1)[0] : null;
      this.saveMoodsRaw(st);
      this._invalidateMoodCaches(id);
      return {
        ok: true,
        undo: {
          viewerId: cur ? cur.id : null,
          stremioId: (cur && cur.stremioId) || null,
          mood,
          customIndex,
          favIndex,
          pinIndex,
          pinEntry,
        },
        state: this.moodsState(),
      };
    },

    restoreCustomMood(undo) {
      if (!undo || !undo.mood || typeof undo.mood.id !== "string" || !undo.mood.custom) {
        return { ok: false, state: this.moodsState() };
      }
      const cur = host.viewer.current();
      if (undo.viewerId && (!cur || cur.id !== undo.viewerId)) return { ok: false, state: this.moodsState() };
      if (undo.stremioId !== undefined && ((cur && cur.stremioId) || null) !== (undo.stremioId || null)) {
        return { ok: false, state: this.moodsState() };
      }
      const kids = this._isKidsNow();
      if (kids && !undo.mood.kidsSafe) return { ok: false, state: this.moodsState() };
      const restoredMood = kids && typeof veraAi !== "undefined" && typeof veraAi.normalizeCustomMood === "function"
        ? { ...veraAi.normalizeCustomMood(undo.mood, undo.mood.line || undo.mood.name, { name: undo.mood.name, type: undo.mood.type || "all", kids: true }), id: undo.mood.id, createdAt: undo.mood.createdAt, updatedAt: undo.mood.updatedAt }
        : undo.mood;
      const st = this.readMoodsRaw();
      const id = restoredMood.id;
      const pinnedIds = new Set(st.pinnedHome.map((p) => p.id));
      if (!st.custom.some((m) => m.id === id)) {
        const at = Math.max(0, Math.min(Number.isInteger(undo.customIndex) ? undo.customIndex : 0, st.custom.length));
        st.custom.splice(at, 0, restoredMood);
        while (st.custom.length > MOOD_CUSTOM_CAP) {
          const dropIdx = st.custom.findLastIndex((m) => m.id !== id && !pinnedIds.has(m.id) && !st.favorites.includes(m.id));
          const fallbackIdx = st.custom.findLastIndex((m) => m.id !== id);
          const gone = st.custom.splice(dropIdx >= 0 ? dropIdx : fallbackIdx, 1)[0];
          if (gone) {
            st.favorites = st.favorites.filter((fid) => fid !== gone.id);
            st.pinnedHome = st.pinnedHome.filter((p) => p.id !== gone.id);
            pinnedIds.delete(gone.id);
            this._invalidateMoodCaches(gone.id);
          }
        }
      }
      if (Number.isInteger(undo.favIndex) && undo.favIndex >= 0 && !st.favorites.includes(id)) {
        st.favorites.splice(Math.min(undo.favIndex, st.favorites.length), 0, id);
      }
      const activePins = st.pinnedHome.filter((p) => !!this.moodById(p.id, st, kids));
      if (Number.isInteger(undo.pinIndex) && undo.pinIndex >= 0 && !st.pinnedHome.some((p) => p.id === id) && activePins.length < 4) {
        const entry = this.normalizePinEntry(undo.pinEntry) || { id, type: null, sort: "popular" };
        st.pinnedHome.splice(Math.min(undo.pinIndex, st.pinnedHome.length), 0, { ...entry, id });
      }
      this.saveMoodsRaw(st);
      return { ok: true, state: this.moodsState() };
    },
  };
}
