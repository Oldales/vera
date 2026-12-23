// Vera: Mood v2 multi-DB candidate sources, per-lens translation, fail-closed eligibility gate,
// live TMDB keyword resolution, seed-title neighborhoods, and AniList GraphQL discovery (internal to Moods).
import { resolveHost } from "../host.js";
import { createAnilistClient } from "../providers/anilist.js";

export function createMoodSources(deps = {}) {
  const host = resolveHost(deps.host);
  const veraSearch = deps.search;
  const veraTags = deps.tags;
  const veraGenres = deps.genres;
  const anilist = deps.anilist || (veraTags && veraTags.anilist) || createAnilistClient({ host });

  const KIDS_FILM = new Set((veraGenres && veraGenres.KIDS_BANNED_FILM_GENRES) || [27, 53, 80, 10752, 10749]);
  const KIDS_TV = new Set((veraGenres && veraGenres.KIDS_BANNED_TV_GENRES) || [10768, 80]);
  const AL_BLOCKED_GENRES = (veraGenres && veraGenres.ANILIST_KIDS_BLOCKED_GENRES) || ["Ecchi", "Hentai", "Horror", "Thriller", "Psychological"];
  const AL_BLOCKED_TAGS = (veraGenres && veraGenres.ANILIST_KIDS_BLOCKED_TAGS) || ["Gore", "Nudity", "Suicide", "Drugs", "Torture"];

  const TV_MAP = { 28: 10759, 12: 10759, 878: 10765, 14: 10765, 10752: 10768, 16: 16, 35: 35, 80: 80, 99: 99, 18: 18, 10751: 10751, 9648: 9648, 37: 37 };
  const TMDB_TO_ANILIST_GENRE = { 27: "Horror", 10749: "Romance", 35: "Comedy", 28: "Action", 12: "Adventure", 18: "Drama", 14: "Fantasy", 9648: "Mystery", 878: "Sci-Fi", 53: "Thriller", 10402: "Music" };
  const positiveGenreIds = (genres) => Object.keys(genres || {}).filter((id) => genres[id] === 1).map(Number);
  const negativeGenreIds = (genres) => Object.keys(genres || {}).filter((id) => genres[id] === -1).map(Number);
  const matchesWord = (text, word) => new RegExp("\\b" + word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "\\b", "i").test(text);
  const KW_CACHE_KEY = "vera.tmdbKwCacheExact";
  const KW_CACHE_TTL = 30 * 86400000;
  const KW_CACHE_MAX = 200;
  const AL_CACHE_KEY = "vera.anilistTmdb";
  const AL_CACHE_TTL = 7 * 86400000;
  const AL_CACHE_MAX = 300;
  const ANILIST_LIST_CACHE_TTL = 30 * 60e3;

  const dedupNum = (arr) => {
    const out = [], seen = new Set();
    for (const v of Array.isArray(arr) ? arr : []) {
      const n = Number(v);
      if (!Number.isInteger(n) || n <= 0 || seen.has(n)) continue;
      seen.add(n);
      out.push(n);
    }
    return out;
  };

  const dedupStr = (arr) => {
    const out = [], seen = new Set();
    for (const v of Array.isArray(arr) ? arr : []) {
      const s = String(v || "").trim();
      if (!s || seen.has(s)) continue;
      seen.add(s);
      out.push(s);
    }
    return out;
  };

  const readLocalJson = (key) => {
    try {
      const raw = host.local.getItem(key);
      return raw ? JSON.parse(raw) : null;
    } catch (_) { return null; }
  };

  const writeLocalJson = (key, data, maxItems, ttlMs) => {
    try {
      if (!data || !data.items) return;
      const now = Date.now();
      for (const [k, v] of Object.entries(data.items)) {
        if (!v || now - Number(v.at || 0) > ttlMs) delete data.items[k];
      }
      const keys = Object.keys(data.items);
      if (keys.length > maxItems) {
        keys.sort((a, b) => (Number(data.items[a].at) || 0) - (Number(data.items[b].at) || 0))
          .slice(0, keys.length - maxItems)
          .forEach((k) => delete data.items[k]);
      }
      host.local.setItem(key, JSON.stringify(data));
    } catch (_) { /* storage full */ }
  };

  const normTitle = (s) => String(s || "")
    .toLowerCase()
    .replace(/['’`´]/g, "")
    .replace(/[^a-z0-9\s]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  const withDeadline = (promise, deadlineMs, fallback = null) => {
    const rem = Math.max(0, Number(deadlineMs) - Date.now());
    let timer = null;
    return Promise.race([
      Promise.resolve(promise).catch(() => fallback),
      new Promise((resolve) => { timer = setTimeout(() => resolve(fallback), rem); }),
    ]).finally(() => { if (timer) clearTimeout(timer); });
  };

  const stripAnimeSeasonSuffix = (title) => {
    let cur = String(title || "").trim();
    for (let i = 0; i < 4; i++) {
      const next = cur
        .replace(/\s*[:\-–—]\s*(?:the\s+)?(?:final\s+season|season\s+\d+|part\s+\d+|cour\s+\d+|\d+(?:st|nd|rd|th)\s+season|chapter\s+\d+).*$/i, "")
        .replace(/\s+(?:the\s+)?(?:final\s+season|season\s+\d+|part\s+\d+|cour\s+\d+|\d+(?:st|nd|rd|th)\s+season)\s*$/i, "")
        .trim();
      if (!next || next === cur) break;
      cur = next;
    }
    return cur;
  };

  const parseAvoidTokens = (avoid) => {
    if (!avoid || typeof avoid !== "string") return [];
    const stop = new Set(["no", "not", "without", "nothing", "avoid", "or", "and", "too", "very", "movies", "movie", "shows", "show", "series", "films", "film"]);
    return avoid
      .toLowerCase()
      .split(/[,;/]+|\band\b|\bor\b/i)
      .map((part) => part.replace(/\b(?:no|not|without|nothing|avoid)\b/gi, "").replace(/[^a-z0-9\s-]+/g, " ").trim())
      .filter((t) => t.length >= 3 && !stop.has(t))
      .slice(0, 6);
  };

  return {
    anilistListCache: new Map(),

    kidsBannedSet(media) {
      return media === "tv" ? KIDS_TV : KIDS_FILM;
    },

    isKidsBanned(media, gid) {
      return this.kidsBannedSet(media).has(Number(gid));
    },

    mapGenreToTv(gid) {
      const n = Number(gid);
      if (n >= 10759 && n <= 10768) return n;
      return TV_MAP[n] || null;
    },

    effectiveKids(mood, viewerKids = false) {
      return !!viewerKids || !!(mood && mood.custom && mood.kidsSafe);
    },

    // 18+ titles for this Mood: only a non-kids viewer who opted in, and never a sticky kids-safe custom Mood
    // (MoodSpec.lean: kids always overrides includeAdult).
    effectiveIncludeAdult(mood, viewerKids = false, viewerAllowAdult = (typeof host.viewer.allowAdult === "function" && host.viewer.allowAdult() === true)) {
      return !viewerKids && viewerAllowAdult === true && !(mood && mood.custom && mood.kidsSafe);
    },

    seedAllowed(seed, kids = false, includeAdult = false) {
      if (!seed || typeof seed !== "object") return false;
      const id = Number(seed.id);
      if (!Number.isInteger(id) || id <= 0) return false;
      const media = seed.media === "tv" || seed.type === "series" ? "tv" : seed.media === "movie" || seed.type === "movie" ? "movie" : null;
      if (!media) return false;
      if ((seed.adult === true || seed.isAdult === true) && !(!kids && includeAdult === true)) return false;
      if (kids) {
        const gids = Array.isArray(seed.genreIds) ? seed.genreIds.map(Number).filter((n) => Number.isInteger(n) && n > 0)
          : (Array.isArray(seed.genre_ids) ? seed.genre_ids.map(Number).filter((n) => Number.isInteger(n) && n > 0) : []);
        // Fail closed in kids mode if genre metadata is missing
        if (!gids.length) return false;
        const banned = this.kidsBannedSet(media);
        if (gids.some((g) => banned.has(g))) return false;
      }
      return true;
    },

    // Deterministic canonical recipe + steer signature (H2 fix): carried across moodPoolKey,
    // vera.moodRank, vera.moodRowCache, moodRows flightKey, TV Home row diff, and Android SearchGridKept.
    moodRecipeSig(mood, eff = null) {
      const m = mood && typeof mood === "object" ? mood : {};
      const f = eff && typeof eff === "object" ? eff : {};
      const sortNums = (a) => dedupNum(a).sort((x, y) => x - y);
      const sortStrs = (a) => dedupStr(a).sort();
      const sortObj = (o) => {
        if (!o || typeof o !== "object" || Array.isArray(o)) return {};
        const out = {};
        for (const k of Object.keys(o).sort()) if (o[k]) out[k] = Number(o[k]);
        return out;
      };
      const seeds = (Array.isArray(f.seeds) ? f.seeds : (Array.isArray(m.seeds) ? m.seeds : []))
        .filter((s) => s && Number(s.id) > 0)
        .map((s) => `${s.media === "tv" || s.type === "series" ? "tv" : "movie"}:${Number(s.id)}`)
        .sort();
      const lenses = (Array.isArray(f.lenses) ? f.lenses : (Array.isArray(m.lenses) ? m.lenses : []))
        .map((l) => ({
          id: String((l && l.id) || ""),
          media: l && l.media === "tv" ? "tv" : "movie",
          g: sortObj(l && l.genres),
          ag: sortNums(l && l.anyGenres),
          eg: sortNums(l && l.excludeGenres),
          kw: sortNums(l && l.keywords),
          ek: sortNums(l && l.excludeKeywords),
          kk: !!(l && l.keepKeywords),
          ...(l?.adultOnly ? { adult: true } : {}),
          ...(l?.kidsOnly ? { kids: true } : {}),
          r: Number(l && l.rating) || 0,
          len: (l && l.length) || "any",
          mv: Number(l && l.maxVotes) || 0,
          ...(l?.minAgeDays ? { age: Number(l.minAgeDays) } : {}),
        }));
      const al = f.anilist || m.anilist;
      const alSig = al && typeof al === "object"
        ? { g: sortStrs(al.genres), t: sortStrs(al.tags), e: sortStrs(al.excludeTags) }
        : null;
      const sort = f.sort || "popular";
      return JSON.stringify({
        id: String(m.id || f.id || ""),
        u: Number(m.updatedAt) || 0,
        t: f.type || m.type || "all",
        s: sort,
        rev: !!f.reverse,
        g: sortObj(f.genres || m.genres),
        vg: sortObj(f.viewerGenres),
        ag: sortNums(f.anyGenres || m.anyGenres),
        tg: sortNums(f.tvGenres || m.tvGenres),
        eg: sortNums(f.excludeGenres || m.excludeGenres),
        kw: sortNums(f.keywords || m.keywords),
        tkw: sortNums(f.tvKeywords || m.tvKeywords),
        ktk: !!(f.keepTvKeywords || m.keepTvKeywords),
        ek: sortNums(f.excludeKeywords || m.excludeKeywords),
        sg: sortStrs(f.subgenres || m.subgenres),
        sd: seeds,
        d: sortNums(f.decades || m.decades),
        l: sortStrs(f.languages || m.languages),
        r: Math.max(Number(f.rating) || 0, Number(m.rating) || 0),
        len: (f.length && f.length !== "any") ? f.length : (m.length || "any"),
        obs: f.obscurity || m.obscurity || "any",
        ...(f.minAgeDays || m.minAgeDays ? { age: Math.max(Number(f.minAgeDays) || 0, Number(m.minAgeDays) || 0) } : {}),
        mv: Number(f.maxVotes || m.maxVotes) || (f.obscurity === "gems" || m.obscurity === "gems" ? 2500 : 0),
        co: sortNums(f.companies || m.companies),
        nw: sortNums(f.networks || m.networks),
        av: String(f.avoid || m.avoid || "").trim().toLowerCase(),
        al: alSig,
        ls: lenses,
        unr: !!f.unreleased,
        hw: f.hideWatched !== false,
        // (1 = the viewer's 18+ opt-in is on for this read, 2 = a custom Mood asking for adult titles)
        ad: (f.includeAdult === true ? 1 : 0) + (m.includeAdult === true ? 2 : 0),
        rfy: sort !== "popular" && !!f.mood?.rankForYou,
        k: f.kids ? (typeof f.kids === "number" ? f.kids : 1) : 0,
        ...(f.descriptionSearch ? { ds: 1 } : {}), // (its description is searched too: vera/reco/moods.js _describes)
      });
    },

    // Build explicit, normalized per-lens discover configs for a mood + viewer overrides.
    // Guarantees: kids safety dominance, exclusion precedence, no mixed AND+OR genres in one call,
    // and consistent maxVotes / short TV runtime rules (matches MoodSpec.lean 1:1).
    moodToLenses(mood, eff = {}, kids = false) {
      const m = mood && typeof mood === "object" ? mood : {};
      const effKids = this.effectiveKids(m, kids);
      const wantType = eff.type === "movie" || eff.type === "series" || eff.type === "all"
        ? eff.type
        : (m.type === "movie" || m.type === "series" ? m.type : "all");
      // (votes: Browse's Most watched, REV 175; TMDB vote_count.desc, merged by vote_count)
      const sort = eff.sort === "newest" || eff.sort === "rated" || eff.sort === "az" || eff.sort === "votes" ? eff.sort : "popular";
      const reverse = !!eff.reverse;
      const unreleased = !!eff.unreleased;
      const viewerGenres = (eff.viewerGenres && typeof eff.viewerGenres === "object") ? eff.viewerGenres : {};
      const viewerDecades = Array.isArray(eff.decades) && eff.decades.length ? dedupNum(eff.decades) : dedupNum(m.decades);
      const viewerLangs = Array.isArray(eff.languages) && eff.languages.length ? dedupStr(eff.languages) : dedupStr(m.languages);
      const viewerRating = Math.max(Number(eff.rating) || 0, Number(m.rating) || 0);
      const viewerLength = (eff.length && eff.length !== "any") ? eff.length : (m.length || "any");
      const obscurity = eff.obscurity || m.obscurity || "any";
      const baseMaxVotes = Number(eff.maxVotes || m.maxVotes) || (obscurity === "gems" ? 2500 : 0);
      const baseExclGenres = dedupNum([...(Array.isArray(m.excludeGenres) ? m.excludeGenres : []), ...(Array.isArray(eff.excludeGenres) ? eff.excludeGenres : [])]);
      const baseExclKw = dedupNum([...(Array.isArray(m.excludeKeywords) ? m.excludeKeywords : []), ...(Array.isArray(eff.excludeKeywords) ? eff.excludeKeywords : [])]);
      const baseCompanies = dedupNum(eff.companies || m.companies);
      const baseNetworks = dedupNum(eff.networks || m.networks);

      const finalizeLens = (raw, idx) => {
        const media = raw.media === "tv" ? "tv" : "movie";
        if (wantType === "movie" && media !== "movie") return null;
        if (wantType === "series" && media !== "tv") return null;
        if (media === "tv" && baseCompanies.length && !baseNetworks.length) return null;
        if (media === "movie" && baseNetworks.length && !baseCompanies.length) return null;
        const banned = this.kidsBannedSet(media);
        const rawRequired = positiveGenreIds(raw.genres);
        const viewerRequired = positiveGenreIds(viewerGenres);
        const toMedia = (id) => media === "tv" ? this.mapGenreToTv(id) : Number(id);
        const mappedExcl = [
          ...baseExclGenres,
          ...(raw.excludeGenres || []),
          ...negativeGenreIds(m.genres),
          ...negativeGenreIds(raw.genres),
          ...negativeGenreIds(viewerGenres),
        ].map(Number).map((id) => {
          const mapped = toMedia(id);
          const pairedRequired = media === "tv" && mapped !== id && [...rawRequired, ...viewerRequired, ...(raw.anyGenres || [])]
            .some((required) => Number(required) !== id && toMedia(required) === mapped);
          return pairedRequired ? null : mapped;
        });
        const exclSet = new Set(dedupNum([...mappedExcl, ...(effKids ? banned : [])]));

        const exclKw = dedupNum([...baseExclKw, ...(Array.isArray(raw.excludeKeywords) ? raw.excludeKeywords : [])]);
        const exclKwSet = new Set(exclKw);

        const allowed = (id) => id && !exclSet.has(id);
        const moodRequired = dedupNum(rawRequired.map(toMedia).filter(allowed));
        const viewerRequiredMapped = dedupNum(viewerRequired.map(toMedia).filter(allowed));
        const required = dedupNum([...moodRequired, ...viewerRequiredMapped]);
        let anyGenres = dedupNum((raw.anyGenres || []).map(toMedia).filter(allowed));
        if ((rawRequired.length || raw.anyGenres?.length) && !moodRequired.length && !anyGenres.length) return null;
        if (required.length) anyGenres = anyGenres.filter((id) => !moodRequired.includes(id));
        const genresObj = Object.fromEntries([...required.map((g) => [g, 1]), ...[...exclSet].map((g) => [g, -1])]);

        const keywords = dedupNum(raw.keywords).filter((k) => !exclKwSet.has(k));
        const lensRating = Math.max(viewerRating, Number(raw.rating) || 0, (raw.maxVotes || baseMaxVotes) > 0 ? 7.0 : 0);
        const lensLength = (viewerLength && viewerLength !== "any") ? viewerLength : (raw.length || "any");
        const lensMaxVotes = Number(raw.maxVotes) || baseMaxVotes || 0;
        const lensLangs = viewerLangs.length ? viewerLangs : dedupStr(raw.languages);
        const lensDecades = viewerDecades.length ? viewerDecades : dedupNum(raw.decades);
        const companies = media === "movie" ? dedupNum([...(raw.companies || []), ...baseCompanies]) : [];
        const networks = media === "tv" ? dedupNum([...(raw.networks || []), ...baseNetworks]) : [];

        const lens = {
          id: String(raw.id || `${media}-${idx}`),
          type: media === "movie" ? "movie" : "series",
          media,
          sort,
          reverse,
          unreleased,
          genres: genresObj,
          anyGenres: required.length ? [] : anyGenres,
          excludeGenres: [...exclSet],
          keywords,
          excludeKeywords: exclKw,
          keepKeywords: !!raw.keepKeywords,
          rating: lensRating,
          length: lensLength,
          maxVotes: lensMaxVotes,
          minAgeDays: Math.max(Number(raw.minAgeDays) || 0, Number(m.minAgeDays) || 0, Number(eff.minAgeDays) || 0),
          obscurity: raw.obscurity || obscurity,
          languages: lensLangs,
          decades: lensDecades,
          company: companies.length ? companies[0] : null,
          companies,
          network: networks.length ? networks[0] : null,
          networks,
        };
        if (!required.length || !anyGenres.length) return lens;
        if (anyGenres.length > 3) return { ...lens, requiredAnyGenres: anyGenres };
        return anyGenres.map((g) => ({ ...lens, id: `${lens.id}:${g}`, genres: { ...genresObj, [g]: 1 } }));
      };

      const rawLenses = [];
      if (Array.isArray(m.lenses) && m.lenses.length) {
        for (const l of m.lenses) {
          if (!l || typeof l !== "object") continue;
          if (effKids && l.adultOnly) continue;
          if (!effKids && l.kidsOnly) continue;
          rawLenses.push(l);
        }
      } else {
        // Synthesize film + TV lenses from custom/legacy mood fields (including SUBGENRES taxonomy TMDB keywords!)
        const subKw = [];
        const subgenres = Array.isArray(m.subgenres) ? m.subgenres : [];
        if (veraGenres && typeof veraGenres.subgenreByKey === "function") {
          for (const k of subgenres) {
            const sp = veraGenres.subgenreByKey(k);
            if (!sp || (effKids && sp.adultOnly)) continue;
            if (Array.isArray(sp.tmdbKeywords)) subKw.push(...sp.tmdbKeywords);
            if (Array.isArray(sp.discoverKeywords)) subKw.push(...sp.discoverKeywords);
            if (Array.isArray(sp.tmdbKw)) subKw.push(...sp.tmdbKw);
          }
        }
        const hasFilmPos = (m.genres && Object.values(m.genres).some((v) => v === 1)) || (Array.isArray(m.anyGenres) && m.anyGenres.length > 0);
        const filmKeywords = dedupNum([...(Array.isArray(m.keywords) ? m.keywords : []), ...subKw]);
        rawLenses.push({
          id: "film-main",
          media: "movie",
          genres: m.genres || {},
          anyGenres: hasFilmPos ? (m.anyGenres || []) : [],
          keywords: filmKeywords,
          rating: Number(m.rating) || 0,
          length: m.length || "any",
          maxVotes: baseMaxVotes,
        });

        const explicitTvGenres = dedupNum(m.tvGenres);
        const explicitTvKw = dedupNum(m.tvKeywords);
        const tvReq = Object.fromEntries(positiveGenreIds(m.genres)
          .map((id) => this.mapGenreToTv(id)).filter(Boolean).map((id) => [id, 1]));
        const tvAny = explicitTvGenres.length ? explicitTvGenres : dedupNum((m.anyGenres || []).map((g) => this.mapGenreToTv(g)));
        const filmAnchorUnmapped = positiveGenreIds(m.genres).some((id) => !this.mapGenreToTv(id));
        if (explicitTvGenres.length || explicitTvKw.length || (!filmAnchorUnmapped && (Object.keys(tvReq).length || tvAny.length || !hasFilmPos))) {
          rawLenses.push({
            id: "tv-main",
            media: "tv",
            genres: tvReq,
            anyGenres: tvAny,
            keywords: dedupNum([...explicitTvKw, ...filmKeywords]),
            keepKeywords: !!m.keepTvKeywords,
            rating: Number(m.rating) || 0,
            length: m.length || "any",
            maxVotes: baseMaxVotes,
          });
        }
      }

      const out = [];
      for (let i = 0; i < rawLenses.length; i++) {
        const built = finalizeLens(rawLenses[i], i);
        if (built) out.push(...(Array.isArray(built) ? built : [built]));
      }
      return out;
    },

    // Unified fail-closed candidate eligibility gate (mirrors MoodSpec.lean candidateEligible 1:1).
    candidateEligible(row, rules = {}) {
      if (!row || !row.t || !row.t.id) return false;
      const t = row.t;
      const media = row.media === "tv" ? "tv" : "movie";
      if (rules.wantMedia && media !== rules.wantMedia) return false;
      if (rules.supportedMedia?.size && !rules.supportedMedia.has(media)) return false;
      const lens = rules.lensById?.get(row.lensId);
      const mediaRules = rules.byMedia?.[media];
      const excluded = lens ? lens.excludeGenres : (mediaRules?.excludeGenres || [...(rules.excludeGenresSet || [])]);
      if (t.adult === true && !(!rules.kids && rules.includeAdult === true)) return false;

      const rawGids = Array.isArray(t.genre_ids) ? t.genre_ids : (Array.isArray(t.genreIds) ? t.genreIds : null);
      const gids = rawGids ? rawGids.map(Number).filter((n) => Number.isInteger(n) && n > 0) : [];
      const needsGenreProof = !!rules.kids || excluded.length > 0;
      if (needsGenreProof && !gids.length) return false;
      if (rules.kids) {
        const banned = this.kidsBannedSet(media);
        if (gids.some((g) => banned.has(g))) return false;
      }
      if (gids.some((g) => excluded.includes(g))) return false;
      const requiredAny = row.requiredAnyGenres || lens?.requiredAnyGenres;
      if (requiredAny?.length && !requiredAny.some((g) => gids.includes(g))) return false;
      if (mediaRules?.anchors?.some((g) => !gids.includes(g))) return false;
      if (rules.hideWatched && rules.excludeTmdbKeys && rules.excludeTmdbKeys.has(`${media}/${t.id}`)) {
        return false;
      }

      const te = veraTags && typeof veraTags.tagFor === "function"
        ? veraTags.tagFor(media === "movie" ? "movie" : "series", t.id)
        : null;

      // Fail-closed excluded keyword check: Discover lenses already sent without_keywords to TMDB;
      // non-Discover sources (seed, anilist, cache) require authoritative keyword evidence (cached kwIds or inline keywordIds).
      if (rules.excludeKeywordsSet && rules.excludeKeywordsSet.size) {
        const inlineKw = Array.isArray(t.keyword_ids) ? t.keyword_ids.map(Number) : (Array.isArray(row.keywordIds) ? row.keywordIds.map(Number) : null);
        const tagKw = te && Array.isArray(te.kwIds) ? te.kwIds.map(Number) : null;
        const kwAuthoritative = row.source === "discover" || row.kwAuthoritative === true || inlineKw !== null || tagKw !== null;
        if (!kwAuthoritative) return false;
        const allKw = [...(inlineKw || []), ...(tagKw || [])];
        if (allKw.some((k) => rules.excludeKeywordsSet.has(k))) return false;
      }

      // Hard avoid-term check across title, overview, and cached tags
      if (Array.isArray(rules.avoidTokens) && rules.avoidTokens.length) {
        const tagStr = te && Array.isArray(te.tags) ? te.tags.join(" ") : "";
        const hay = `${t.title || ""} ${t.name || ""} ${t.overview || ""} ${tagStr}`.toLowerCase();
        for (const tok of rules.avoidTokens) {
          if (tok && matchesWord(hay, tok)) return false;
        }
      }

      // Date / unreleased / decades / languages / rating checks
      const rawDate = String(t.release_date || t.first_air_date || "");
      if (!rules.unreleased && rules.today && rawDate && rawDate > rules.today) return false;
      const minAgeDays = Number(lens?.minAgeDays ?? rules.minAgeDays) || 0;
      if (minAgeDays > 0 && !rules.unreleased) {
        const latest = new Date(Date.parse(rules.today || new Date().toISOString().slice(0, 10)) - minAgeDays * 86400000).toISOString().slice(0, 10);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(rawDate) || rawDate > latest) return false;
      }
      if (veraSearch && typeof veraSearch.accepts === "function") {
        if (!veraSearch.accepts(t, { decades: rules.decades || [], languages: rules.languages || [] })) return false;
      }
      const rating = Number(lens?.rating ?? mediaRules?.rating ?? rules.rating) || 0;
      if (!row.legacyCache && rating > 0 && (!(Number(t.vote_average) > 0) || Number(t.vote_average) < rating - 0.2)) return false;
      const minVotes = Number(row.minVotes ?? rules.minVotes ?? mediaRules?.minVotes) || 0;
      if (!row.legacyCache && minVotes > 0 && t.vote_count != null && Number(t.vote_count) < minVotes) return false;
      const maxVotes = Number(lens?.maxVotes ?? rules.maxVotes) || 0;
      if (maxVotes > 0 && Number(t.vote_count) > maxVotes) return false;
      return true;
    },

    buildGateRules(mood, eff = {}, { kids = false, excludeTmdbKeys = null, includeAdult = undefined } = {}) {
      const m = mood && typeof mood === "object" ? mood : {};
      const effKids = this.effectiveKids(m, kids);
      const effIncludeAdult = this.effectiveIncludeAdult(m, effKids, includeAdult === undefined
        ? (typeof host.viewer.allowAdult === "function" && host.viewer.allowAdult() === true) : includeAdult === true);
      const adultOnlyMood = effIncludeAdult && !!(m.custom && m.includeAdult);
      const wantMedia = eff.type === "movie" ? "movie" : (eff.type === "series" ? "tv" : null);
      const rawExcl = dedupNum([...(m.excludeGenres || []), ...(eff.excludeGenres || []), ...negativeGenreIds(m.genres), ...negativeGenreIds(eff.viewerGenres)]);
      const lensById = new Map(this.moodToLenses(m, eff, kids).map((lens) => [lens.id, lens]));
      const supportedMedia = new Set([...lensById.values()].map((lens) => lens.media));
      const byMedia = {};
      // (the genres the viewer picked in the grid are required too, whichever source a title came from)
      const anchors = [...((!m.lenses?.length || m.id === "anime-vibes") ? positiveGenreIds(m.genres) : []), ...positiveGenreIds(eff.viewerGenres)];
      for (const media of ["movie", "tv"]) {
        const lenses = [...lensById.values()].filter((lens) => lens.media === media);
        const excludeGenres = lenses.length
          ? lenses[0].excludeGenres.filter((g) => lenses.every((lens) => lens.excludeGenres.includes(g)))
          : dedupNum(rawExcl.map((g) => media === "tv" ? this.mapGenreToTv(g) : g));
        const rating = lenses.length ? Math.min(...lenses.map((lens) => lens.rating)) : Math.max(Number(eff.rating) || 0, Number(m.rating) || 0);
        const maximum = Number(eff.maxVotes || m.maxVotes) || (eff.obscurity === "gems" || m.obscurity === "gems" ? 2500 : 0);
        byMedia[media] = {
          excludeGenres,
          rating,
          anchors: dedupNum(anchors.map((g) => media === "tv" ? this.mapGenreToTv(g) : g).filter((g) => !excludeGenres.includes(g))),
          minVotes: maximum > 0 ? Math.min(maximum, 50) : adultOnlyMood ? 0 : rating > 0 ? (media === "movie" ? 50 : 20) : (media === "movie" ? 25 : 10),
        };
      }
      const exclKwSet = new Set(dedupNum([...(Array.isArray(m.excludeKeywords) ? m.excludeKeywords : []), ...(Array.isArray(eff.excludeKeywords) ? eff.excludeKeywords : [])]));
      const avoidTokens = parseAvoidTokens(String(eff.avoid || m.avoid || ""));
      return {
        wantMedia,
        kids: effKids,
        includeAdult: effIncludeAdult,
        adultOnlyMood,
        excludeGenresSet: new Set(rawExcl),
        rawExcludeGenres: rawExcl,
        supportedMedia,
        byMedia,
        lensById,
        excludeKeywordsSet: exclKwSet,
        avoidTokens,
        hideWatched: eff.hideWatched !== false,
        excludeTmdbKeys,
        unreleased: !!eff.unreleased,
        today: new Date().toISOString().slice(0, 10),
        decades: Array.isArray(eff.decades) && eff.decades.length ? eff.decades : (Array.isArray(m.decades) ? m.decades : []),
        languages: Array.isArray(eff.languages) && eff.languages.length ? eff.languages : (Array.isArray(m.languages) ? m.languages : []),
        rating: Math.max(Number(eff.rating) || 0, Number(m.rating) || 0),
        minAgeDays: Math.max(Number(eff.minAgeDays) || 0, Number(m.minAgeDays) || 0),
        maxVotes: Number(eff.maxVotes || m.maxVotes) || (eff.obscurity === "gems" || m.obscurity === "gems" ? 2500 : 0),
      };
    },

    // Exact TMDB /search/keyword resolver (cached for 30 days).
    async resolveTmdbKeywords(terms, deadline = Date.now() + 2500) {
      if (!Array.isArray(terms) || !terms.length || !veraSearch || typeof veraSearch.get !== "function") return [];
      const cleanTerms = dedupStr(terms.map((t) => String(t || "").toLowerCase().trim()).filter((t) => t.length >= 3 && t.length <= 32)).slice(0, 3);
      if (!cleanTerms.length) return [];
      const cache = readLocalJson(KW_CACHE_KEY) || { v: 1, items: {} };
      if (!cache.items || typeof cache.items !== "object") cache.items = {};
      const KW_EMPTY_TTL = 6 * 3600e3;
      const now = Date.now();
      const out = [];
      const toFetch = [];
      for (const term of cleanTerms) {
        const hit = cache.items[term];
        const ttl = hit && Array.isArray(hit.ids) && hit.ids.length === 0 ? KW_EMPTY_TTL : KW_CACHE_TTL;
        if (hit && now - Number(hit.at || 0) <= ttl && Array.isArray(hit.ids)) {
          out.push(...hit.ids);
        } else {
          toFetch.push(term);
        }
      }
      if (toFetch.length && Date.now() < deadline - 250) {
        let dirty = false;
        const fetched = await Promise.all(toFetch.map(async (term) => {
          if (Date.now() >= deadline - 150) return [];
          const res = await veraSearch.get("search/keyword", { query: term, page: 1 }).catch(() => null);
          if (!res || !Array.isArray(res.results)) return [];
          const ids = [];
          for (const r of res.results) {
            if (!r || !Number.isInteger(r.id) || !r.name) continue;
            const nm = String(r.name).toLowerCase().trim();
            if (nm === term) {
              ids.push(r.id);
              if (ids.length >= 2) break;
            }
          }
          cache.items[term] = { at: Date.now(), ids };
          dirty = true;
          return ids;
        }));
        for (const list of fetched) out.push(...list);
        if (dirty) writeLocalJson(KW_CACHE_KEY, cache, KW_CACHE_MAX, KW_CACHE_TTL);
      }
      return dedupNum(out).slice(0, 6);
    },

    // Seed-title neighborhood lens: pulls TMDB recommendations (+ similar fallback) for up to 3 seeds
    async fetchSeedCandidates(seeds, rules, { deadline = Date.now() + 3000, check = () => {} } = {}) {
      if (!Array.isArray(seeds) || !seeds.length || !veraSearch || typeof veraSearch.get !== "function") return [];
      const validSeeds = seeds.filter((s) => this.seedAllowed(s, rules.kids, rules.includeAdult === true)).slice(0, 3);
      if (!validSeeds.length) return [];
      const perSeed = await Promise.all(validSeeds.map(async (seed) => {
        if (Date.now() >= deadline - 200) return [];
        const media = seed.media === "tv" || seed.type === "series" ? "tv" : "movie";
        if (rules.wantMedia && media !== rules.wantMedia) return [];
        const rec = await withDeadline(veraSearch.get(`${media}/${Number(seed.id)}/recommendations`, { page: 1 }), deadline, null);
        check();
        let rows = Array.isArray(rec && rec.results) ? rec.results : [];
        if (rows.length < 8 && Date.now() < deadline - 400) {
          const sim = await withDeadline(veraSearch.get(`${media}/${Number(seed.id)}/similar`, { page: 1 }), deadline, null);
          check();
          if (sim && Array.isArray(sim.results)) rows = [...rows, ...sim.results];
        }
        const out = [];
        const seen = new Set();
        for (const t of rows) {
          if (!t || !t.id || Number(t.id) === Number(seed.id)) continue;
          const k = `${media}:${t.id}`;
          if (seen.has(k)) continue;
          const row = { key: k, t, media, source: "seed" };
          if (!this.candidateEligible(row, rules)) continue;
          seen.add(k);
          out.push(row);
          if (out.length >= 16) break;
        }
        return out;
      }));
      check();
      return perSeed.filter((l) => l.length > 0);
    },

    // Determine whether a mood should invoke the AniList GraphQL discovery lens
    shouldUseAnilist(mood, eff = {}) {
      if (!mood || typeof mood !== "object" || eff.sort === "az") return false;
      if (mood.id === "anime-vibes") return true;
      const al = mood.anilist;
      if (al && ((Array.isArray(al.genres) && al.genres.length) || (Array.isArray(al.tags) && al.tags.length))) return true;
      const subs = Array.isArray(mood.subgenres) ? mood.subgenres : [];
      if (veraGenres && veraGenres.SUBGENRES && subs.some((k) => veraGenres.SUBGENRES[k] && veraGenres.SUBGENRES[k].anime)) return true;
      const langs = Array.isArray(eff.languages) && eff.languages.length ? eff.languages : (Array.isArray(mood.languages) ? mood.languages : []);
      const posG = [...Object.keys(mood.genres || {}).filter((k) => mood.genres[k] === 1).map(Number), ...(Array.isArray(mood.anyGenres) ? mood.anyGenres.map(Number) : [])];
      if (langs.includes("ja") && posG.includes(16)) return true;
      return false;
    },

    // AniList GraphQL discovery lens (free, no key): respects shared 20/min budget & 429 cooldown with veraTags,
    // strips season/part suffixes for TV series identity (e.g. Attack on Titan Final Season 2020 -> TMDB 2013),
    // caches AniList->TMDB mappings 7 days, and merges AniList tags cleanly via veraTags.mergeTags().
    async fetchAnilistCandidates(mood, rules, { deadline = Date.now() + 3000, cacheOnly = false, check = () => {} } = {}) {
      if (!host.hasFetch() || !veraSearch || typeof veraSearch.get !== "function") return [];
      const kids = !!rules.kids;
      const allowAdult = !kids && rules.includeAdult === true;
      const adultOnlyMood = allowAdult && !!(mood && mood.custom && mood.includeAdult);
      const al = (mood && mood.anilist && typeof mood.anilist === "object") ? mood.anilist : {};
      const subs = Array.isArray(mood && mood.subgenres) ? mood.subgenres : [];
      const subGenres = [], subTags = [];
      for (const k of subs) {
        const sp = veraGenres && typeof veraGenres.subgenreByKey === "function" ? veraGenres.subgenreByKey(k) : null;
        if (!sp || (kids && sp.adultOnly)) continue;
        if (Array.isArray(sp.anilistGenres)) subGenres.push(...sp.anilistGenres);
        if (Array.isArray(sp.anilistTags)) subTags.push(...sp.anilistTags);
      }
      const blockedG = new Set((kids ? [...AL_BLOCKED_GENRES, "Erotica"] : []).map((x) => String(x).trim().toLowerCase()));
      const blockedT = new Set((kids ? [...AL_BLOCKED_TAGS, "Erotica", "Sexual Content", "Gore", "Nudity"] : []).map((x) => String(x).trim().toLowerCase()));
      const genreIn = dedupStr([...(Array.isArray(al.genres) ? al.genres : []), ...subGenres]).filter((g) => !blockedG.has(String(g).trim().toLowerCase())).slice(0, 4);
      const tagIn = dedupStr([...(Array.isArray(al.tags) ? al.tags : []), ...subTags]).filter((t) => !blockedT.has(String(t).trim().toLowerCase())).slice(0, 4);
      const genreNotIn = dedupStr([...(kids ? AL_BLOCKED_GENRES : []), ...(rules.rawExcludeGenres || mood?.excludeGenres || []).map((g) => TMDB_TO_ANILIST_GENRE[g])]);
      const tagNotIn = dedupStr([...(Array.isArray(al.excludeTags) ? al.excludeTags : []), ...(kids ? AL_BLOCKED_TAGS : [])]);
      const formatIn = rules.wantMedia === "movie"
        ? ["MOVIE"]
        : rules.wantMedia === "tv"
          ? ["TV", "TV_SHORT", "OVA", "ONA"]
          : (adultOnlyMood ? ["TV", "MOVIE", "TV_SHORT", "OVA", "ONA"] : ["TV", "MOVIE", "TV_SHORT", "ONA"]);

      const listKey = JSON.stringify({ g: genreIn, t: tagIn, gn: genreNotIn, tn: tagNotIn, f: formatIn, k: kids ? 1 : 0, a: adultOnlyMood ? 2 : (allowAdult ? 1 : 0) });
      const cachedList = this.anilistListCache.get(listKey);
      let mediaList = null;
      if (cachedList && Date.now() - cachedList.at <= ANILIST_LIST_CACHE_TTL) {
        mediaList = cachedList.rows;
      } else if (!cacheOnly && Date.now() < deadline - 400) {
        const perPage = adultOnlyMood ? 50 : 20;
        const maxPages = adultOnlyMood ? 2 : 1;
        // (adult custom Mood with profile opt-in on: target isAdult:true on AniList; general opt-in: omit isAdult so both return; default: isAdult:false)
        const adultArg = adultOnlyMood ? "isAdult:true," : (allowAdult ? "" : "isAdult:false,");
        const q = `query($page:Int,$perPage:Int,$formatIn:[MediaFormat],$genreIn:[String],$tagIn:[String],$genreNotIn:[String],$tagNotIn:[String]){Page(page:$page,perPage:$perPage){media(type:ANIME,${adultArg}format_in:$formatIn,genre_in:$genreIn,tag_in:$tagIn,genre_not_in:$genreNotIn,tag_not_in:$tagNotIn,sort:[SCORE_DESC,POPULARITY_DESC]){id format startDate{year} title{english romaji} genres tags{name rank isMediaSpoiler} studios(isMain:true){nodes{name}}}}}`;
        const collected = [];
        const seenAl = new Set();
        for (let pg = 1; pg <= maxPages; pg++) {
          if (pg > 1 && Date.now() >= deadline - 600) break;
          const vars = {
            page: pg,
            perPage,
            formatIn,
            ...(genreIn.length ? { genreIn } : {}),
            ...(tagIn.length ? { tagIn } : {}),
            ...(genreNotIn.length ? { genreNotIn } : {}),
            ...(tagNotIn.length ? { tagNotIn } : {}),
          };
          const ms = Math.max(800, Math.min(2600, deadline - Date.now() - 200));
          const res = await anilist.query(q, vars, { timeoutMs: ms });
          check();
          if (!res.ok || !res.data || !res.data.Page || !Array.isArray(res.data.Page.media)) {
            if (pg === 1) return []; // Never cache transient AniList network/timeout/5xx/429 failures for 30 minutes!
            break;
          }
          const pageRows = res.data.Page.media;
          for (const row of pageRows) {
            if (!row || !row.id || seenAl.has(row.id)) continue;
            seenAl.add(row.id);
            collected.push(row);
          }
          if (pageRows.length < perPage) break;
        }
        mediaList = collected;
        this.anilistListCache.set(listKey, { at: Date.now(), rows: mediaList });
        while (this.anilistListCache.size > 20) this.anilistListCache.delete(this.anilistListCache.keys().next().value);
      }
      if (!Array.isArray(mediaList) || !mediaList.length) return [];

      // Resolve AniList entries to TMDB entries (using 7d cache + base-title matching + bounded lookups)
      const mapCache = readLocalJson(AL_CACHE_KEY) || { v: 1, items: {} };
      if (!mapCache.items || typeof mapCache.items !== "object") mapCache.items = {};
      const now = Date.now();
      let dirty = false;
      const out = [];
      const seenTmdb = new Set();
      const pending = [];

      const applyResolved = (entry, tmdbRow, media) => {
        if (!tmdbRow || !tmdbRow.id) return;
        const k = `${media}:${tmdbRow.id}`;
        if (seenTmdb.has(k)) return;
        const row = { key: k, t: tmdbRow, media, source: "anilist" };
        if (!this.candidateEligible(row, rules)) return;
        seenTmdb.add(k);
        out.push(row);
        // Merge AniList genres & spoiler-free tags via single veraTags API
        if (veraTags && typeof veraTags.mergeTags === "function") {
          const alTags = [
            ...(Array.isArray(entry.genres) ? entry.genres.slice(0, 3) : []),
            ...(Array.isArray(entry.tags) ? entry.tags.filter((x) => x && !x.isMediaSpoiler && Number(x.rank) >= 65).slice(0, 5).map((x) => x.name) : []),
          ];
          const studio = entry.studios && entry.studios.nodes && entry.studios.nodes[0] ? entry.studios.nodes[0].name : "";
          veraTags.mergeTags(media === "movie" ? "movie" : "series", tmdbRow.id, "anilist", alTags, studio);
        }
      };

      const pickBestTmdb = (results, media, baseNorms, alYear) => {
        let best = null, bestScore = 0;
        for (const r of Array.isArray(results) ? results : []) {
          if (!r || !r.id || (r.adult && !allowAdult)) continue;
          const gids = Array.isArray(r.genre_ids) ? r.genre_ids : [];
          if (!gids.includes(16)) continue; // Must be Animation
          const candNames = [r.name, r.original_name, r.title, r.original_title].map(normTitle).filter(Boolean);
          let nameScore = 0;
          for (const bn of baseNorms) {
            for (const cn of candNames) {
              if (cn === bn) nameScore = Math.max(nameScore, 1.0);
              else if (bn.length >= 5 && (cn.startsWith(bn + " ") || bn.startsWith(cn + " "))) nameScore = Math.max(nameScore, 0.8);
            }
          }
          if (nameScore < 0.8) continue;
          const tmdbYear = Number(String(r.release_date || r.first_air_date || "").slice(0, 4)) || 0;
          if (alYear > 0 && tmdbYear > 0) {
            if (media === "movie" && Math.abs(tmdbYear - alYear) > 1) continue;
            // TV multi-season entries (e.g. Attack on Titan Final Season 2020) map strictly to original series first_air_date <= alYear
            if (media === "tv" && tmdbYear > alYear) continue;
          }
          const score = nameScore * 10 + (r.original_language === "ja" ? 2 : 0) + Math.min(2, (Number(r.vote_count) || 0) / 500);
          if (score > bestScore) { bestScore = score; best = r; }
        }
        return best;
      };

      const pendingCap = adultOnlyMood ? 24 : 8;
      for (const entry of mediaList) {
        if (!entry || !entry.id) continue;
        const media = entry.format === "MOVIE" ? "movie" : "tv";
        if (rules.wantMedia && media !== rules.wantMedia) continue;
        // (an opted-in lookup may resolve to an adult TMDB row: keep it out of the plain lookup's cache)
        const cKey = `${media}:${entry.id}${allowAdult ? ":a" : ""}`;
        const hit = mapCache.items[cKey];
        if (hit && now - Number(hit.at || 0) <= AL_CACHE_TTL) {
          if (hit.t) applyResolved(entry, hit.t, media);
        } else if (!cacheOnly && pending.length < pendingCap) {
          pending.push({ entry, media, cKey });
        }
      }

      if (pending.length && Date.now() < deadline - 250) {
        let idx = 0;
        const workerCount = adultOnlyMood ? Math.min(4, pending.length) : Math.min(3, pending.length);
        const workers = Array.from({ length: workerCount }, async () => {
          while (idx < pending.length && Date.now() < deadline - 200) {
            const job = pending[idx++];
            const { entry, media, cKey } = job;
            const rawEng = entry.title && entry.title.english ? entry.title.english : "";
            const rawRom = entry.title && entry.title.romaji ? entry.title.romaji : "";
            const queryTitle = stripAnimeSeasonSuffix(rawEng || rawRom);
            if (!queryTitle) continue;
            const baseNorms = dedupStr([normTitle(stripAnimeSeasonSuffix(rawEng)), normTitle(stripAnimeSeasonSuffix(rawRom)), normTitle(rawEng), normTitle(rawRom)]);
            const alYear = Number(entry.startDate && entry.startDate.year) || 0;
            const sr = await withDeadline(veraSearch.get(`search/${media}`, { query: queryTitle, include_adult: allowAdult, page: 1 }), deadline, null);
            check();
            // Never cache transient TMDB lookup failures as 7-day misses!
            if (sr && Array.isArray(sr.results)) {
              const best = pickBestTmdb(sr.results, media, baseNorms, alYear);
              mapCache.items[cKey] = { at: Date.now(), t: best || null };
              dirty = true;
              if (best) applyResolved(entry, best, media);
            }
          }
        });
        await Promise.all(workers);
        if (dirty) writeLocalJson(AL_CACHE_KEY, mapCache, AL_CACHE_MAX, AL_CACHE_TTL);
      }

      return out;
    },

    // Merge multiple candidate lens lists with deduplication, consensus lensHits counting, and fail-closed gate.
    // For popular: round-robin interleaves so every lens competes fairly. For newest/rated/az: merges in exact sort order.
    mergeMoodLenses(lensLists, { sort = "popular", reverse = false, rules = null } = {}) {
      const lists = (Array.isArray(lensLists) ? lensLists : []).filter((l) => Array.isArray(l) && l.length > 0);
      if (!lists.length) return [];

      // Count multi-lens consensus hits per canonical key
      const hitCounts = new Map();
      for (const l of lists) {
        const local = new Set();
        for (const r of l) {
          if (!r || !r.key || local.has(r.key)) continue;
          local.add(r.key);
          hitCounts.set(r.key, (hitCounts.get(r.key) || 0) + 1);
        }
      }

      const merged = [];
      const seen = new Set();
      const maxLen = Math.max(...lists.map((l) => l.length), 0);
      for (let i = 0; i < maxLen; i++) {
        for (const l of lists) {
          const row = l[i];
          if (!row || !row.key || seen.has(row.key)) continue;
          if (rules && !this.candidateEligible(row, rules)) continue;
          seen.add(row.key);
          merged.push({ ...row, lensHits: Math.max(Number(row.lensHits) || 1, hitCounts.get(row.key) || 1) });
        }
      }

      if (sort !== "popular" || reverse) {
        const val = (r) => {
          const t = r.t || {};
          if (sort === "newest") return String(t.release_date || t.first_air_date || "");
          if (sort === "rated") return Number(t.vote_average) || 0;
          if (sort === "votes") return Number(t.vote_count) || 0;
          if (sort === "az") return String(t.title || t.name || "").toLowerCase();
          return Number(t.popularity) || 0;
        };
        const asc = (sort === "az") !== !!reverse;
        merged.sort((a, b) => {
          const x = val(a), y = val(b);
          if (x === y) return 0;
          return asc ? (x < y ? -1 : 1) : (x > y ? -1 : 1);
        });
      }
      return merged;
    },

    // Multi-lens consensus bonus (exact 1:1 with MoodSpec.lean: [1.0, 1.36], monotone in lensHits)
    computeConsensusBonus(lensHits = 1) {
      const n = Math.max(1, Number(lensHits) || 1);
      const extra = n > 1 ? Math.min(3, n - 1) : 0;
      return (1000 + 120 * extra) / 1000;
    },

    // Cross-DB deterministic tag fit multiplier (exact 1:1 with MoodSpec.lean: [0.35, 1.60])
    computeTagFit(tagEntry, mood, overview = "", media = null) {
      const m = mood && typeof mood === "object" ? mood : {};
      const wantSubs = Array.isArray(m.subgenres) ? m.subgenres : [];
      const avoidTokens = parseAvoidTokens(m.avoid);
      const tags = (tagEntry && Array.isArray(tagEntry.tags)) ? tagEntry.tags : [];
      let matched = 0;
      const kwIdsHere = tagEntry && Array.isArray(tagEntry.kwIds) ? tagEntry.kwIds : [];
      if (wantSubs.length && (tags.length || kwIdsHere.length) && veraGenres && typeof veraGenres.matchSubgenres === "function") {
        // Same rule as the catalog's tags: keyword IDs count, retrieval-only keyword names only as weak cues.
        const hitSubs = new Set(veraGenres.matchSubgenres(tags, kwIdsHere));
        for (const s of wantSubs) if (hitSubs.has(s)) matched++;
      }
      const keywords = dedupNum([
        ...(m.keywords || []),
        ...(media === "tv" ? m.tvKeywords || [] : []),
        ...(m.lenses || []).filter((lens) => !media || lens.media === media).flatMap((lens) => lens.keywords || []),
      ]);
      if (keywords.length && Array.isArray(tagEntry?.kwIds)) {
        for (const k of tagEntry.kwIds) if (keywords.includes(Number(k))) matched++;
      }
      let avoidHits = 0;
      if (avoidTokens.length) {
        const hay = [...tags, String(overview || "")].join(" ").toLowerCase();
        for (const tok of avoidTokens) if (matchesWord(hay, tok)) avoidHits++;
      }
      const boost = 150 * Math.min(4, matched);
      const pen = 325 * Math.min(2, avoidHits);
      const raw = Math.max(0, 1000 + boost - pen);
      return Math.min(1600, Math.max(350, raw)) / 1000;
    },
  };
}
