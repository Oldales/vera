// Episode alias resolution & TMDB season-alignment checks (extracted from vera/search.js).
// Directly importable as an ES module and synced into dxbi.plugin.js via `node vera/sync-modules.mjs`.

export const EP_ALIAS_LOCALES = {
  es: ["es-ES", "es-MX"], esla: ["es-MX", "es-ES"], pl: ["pl-PL"], fr: ["fr-FR"], de: ["de-DE"], it: ["it-IT"],
  pt: ["pt-BR", "pt-PT"], ru: ["ru-RU"], ja: ["ja-JP"], ko: ["ko-KR"], zh: ["zh-CN", "zh-TW"], tr: ["tr-TR"], nl: ["nl-NL"],
};

// The TMDB locales worth asking for this episode's titles, from its streams: raw entries ({ st, addon }) or
// normalized ones ({ st, hint, d }), so it can run before veraOnlyThisEpisode drops anything.
export function detectStreamAliasLangs(entries) {
  const score = new Map();
  const LABELS = [
    [/spanish \(latin|latino|latam/i, "esla"], [/spanish|castilian/i, "es"], [/polish/i, "pl"], [/french/i, "fr"],
    [/german/i, "de"], [/italian/i, "it"], [/portuguese/i, "pt"], [/russian/i, "ru"], [/turkish/i, "tr"], [/dutch/i, "nl"],
  ];
  const WORDS = {
    spanish: "es", español: "es", espanol: "es", castellano: "es", esp: "es", spa: "es",
    latino: "esla", lat: "esla", latam: "esla",
    polish: "pl", polski: "pl", pl: "pl", pldub: "pl", pol: "pl", lektor: "pl", napisy: "pl", odcinek: "pl", sezon: "pl",
    french: "fr", français: "fr", francais: "fr", vostfr: "fr", truefrench: "fr", vff: "fr", vfq: "fr", vf: "fr", fre: "fr", fra: "fr",
    german: "de", deutsch: "de", ger: "de", folge: "de", staffel: "de",
    italian: "it", italiano: "it", ita: "it",
    portuguese: "pt", português: "pt", portugues: "pt", dublado: "pt", legendado: "pt", ptbr: "pt",
    russian: "ru", rus: "ru",
    turkish: "tr", türkçe: "tr", turkce: "tr", tur: "tr",
    dutch: "nl", nld: "nl",
  };
  const FLAGS = [["🇪🇸", "es"], ["🇲🇽", "esla"], ["🇦🇷", "esla"], ["🇵🇱", "pl"], ["🇫🇷", "fr"], ["🇩🇪", "de"], ["🇮🇹", "it"],
    ["🇧🇷", "pt"], ["🇵🇹", "pt"], ["🇷🇺", "ru"], ["🇹🇷", "tr"], ["🇳🇱", "nl"]];
  const SPANISH_WORDS = new Set(["el", "la", "los", "las", "del", "por", "para", "con", "sin", "una", "uno", "aventuras", "episodio", "capitulo", "capítulo", "temporada"]);
  const byLetters = (text) => {
    const found = new Set();
    if (/\p{Script=Hangul}/u.test(text)) found.add("ko");
    if (/[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(text)) found.add("ja");
    else if (/\p{Script=Han}/u.test(text)) found.add("zh");
    if (/\p{Script=Cyrillic}/u.test(text)) found.add("ru");
    const low = text.toLowerCase();
    const pt = /[ãõ]/.test(low), tr = /[şğı]/.test(low), it = /[ìò]/.test(low);
    if (/[ñ¿¡]/.test(low)) found.add("es");
    if (/[ąćęłńśźż]/.test(low)) found.add("pl");
    if (pt) found.add("pt");
    if (tr) found.add("tr");
    if (/ß/.test(low) || (/[äöü]/.test(low) && !tr && !found.has("es"))) found.add("de");
    const frOnly = /[œæâêîôûëïç]/.test(low) && !pt && !tr;
    if (frOnly || (/[èàù]/.test(low) && !it && !pt)) found.add("fr");
    else if (it && /[àèìòù]/.test(low)) found.add("it");
    if (!found.has("es") && !frOnly && !pt && /[áéíóú]/.test(low) &&
      low.split(/[^\p{L}\p{N}]+/u).some((w) => SPANISH_WORDS.has(w))) found.add("es");
    return found;
  };
  for (const x of Array.isArray(entries) ? entries : []) {
    if (!x || typeof x !== "object") continue;
    const st = x.st && typeof x.st === "object" ? x.st : {};
    const hints = st.behaviorHints && typeof st.behaviorHints === "object" ? st.behaviorHints : {};
    const file = String((x.hint && x.hint.filename) || hints.filename || "");
    const text = [file, st.title, st.description, st.name].filter((t) => typeof t === "string" && t).join("\n");
    const mine = new Set();
    for (const l of x.d && Array.isArray(x.d.langs) ? x.d.langs : []) {
      const hit = LABELS.find(([re]) => re.test(String(l || "")));
      if (hit) mine.add(hit[1]);
    }
    for (const w of text.toLowerCase().split(/[^\p{L}\p{N}]+/u)) if (WORDS[w]) mine.add(WORDS[w]);
    for (const [flag, lang] of FLAGS) if (text.includes(flag)) mine.add(lang);
    for (const lang of byLetters(text)) mine.add(lang);
    for (const lang of mine) score.set(lang, (score.get(lang) || 0) + 1);
  }
  const out = [];
  for (const [lang] of [...score.entries()].sort((a, b) => b[1] - a[1])) {
    for (const loc of EP_ALIAS_LOCALES[lang] || []) if (!out.includes(loc)) out.push(loc);
  }
  return out.slice(0, 4);
}

export function createEpisodeAliases(deps = {}) {
  const tmdbGet = typeof deps.tmdbGet === "function"
    ? deps.tmdbGet
    : (path, params) => {
        if (typeof veraSearch !== "undefined" && veraSearch && typeof veraSearch.get === "function") return veraSearch.get(path, params);
        return Promise.reject(new Error("tmdbGet unavailable"));
      };
  const hasTmdbKey = typeof deps.hasTmdbKey === "function"
    ? deps.hasTmdbKey
    : typeof deps.tmdbGet === "function"
      ? () => true
      : () => (typeof apiKey === "function" && !!apiKey("tmdbKey"));
  const getStore = typeof deps.getStore === "function"
    ? deps.getStore
    : deps.store !== undefined
      ? () => deps.store
      : () => (typeof localStorage !== "undefined" ? localStorage : null);
  const nowFn = deps.clock && typeof deps.clock.now === "function" ? () => deps.clock.now() : () => Date.now();
  const catalogFilmYear = typeof deps.catalogFilmYear === "function" ? deps.catalogFilmYear : null;
  const catalogTitleIdentity = typeof deps.catalogTitleIdentity === "function" ? deps.catalogTitleIdentity : null;
  const getLog = typeof deps.debug === "function"
    ? () => deps.debug
    : typeof deps.log === "function"
      ? () => deps.log
      : () => (typeof log === "function" ? log : null);

  return {
    EP_ALIAS_STORE: "vera.epAliases",
    EP_ALIAS_MAX: 40,
    EP_ALIAS_TTL: 14 * 86400000,
    EP_ALIAS_MISS_TTL: 10 * 60000,
    EP_ALIAS_MEM_MAX: 200,
    FILM_YEAR_STORE: "vera.filmYears",
    FILM_YEAR_MAX: 500,
    FILM_YEAR_TTL: 30 * 86400000,
    FILM_YEAR_MISS_TTL: 10 * 60000,
    TITLE_ID_STORE: "vera.titleIdentity",
    TITLE_ID_MAX: 500,
    TITLE_ID_TTL: 14 * 86400000,
    TITLE_ID_MISS_TTL: 10 * 60000,
    ALIAS_FAIL_TTL: 10 * 60000,
    ALIAS_FAIL_MAX: 500,
    EP_ALIAS_LOCALES,
    findCache: deps.findCache instanceof Map ? deps.findCache : new Map(),
    aliasCache: new Map(),
    aliasPending: new Map(),
    filmYearCache: new Map(),
    filmYearPending: new Map(),
    titleIdCache: new Map(),
    titleIdPending: new Map(),
    showTranslationsCache: new Map(),
    aliasFail: new Map(),
    aliasGen: 0,
    alignStats: null,
    aliasTraceSeen: null,

    tmdbFind(id) {
      if (typeof deps.tmdbFind === "function") return deps.tmdbFind(id);
      if (!this.findCache.has(id)) {
        const p = Promise.resolve().then(() => tmdbGet("find/" + id, { external_source: "imdb_id" }));
        this.findCache.set(id, p);
        p.catch(() => this.findCache.delete(id));
        if (this.findCache.size > 3000) this.findCache.delete(this.findCache.keys().next().value);
      }
      return this.findCache.get(id);
    },
    detectStreamAliasLangs,
    _readAliasStore() {
      const storage = getStore();
      if (!storage || typeof storage.getItem !== "function") return { v: 1, items: {} };
      try {
        const d = JSON.parse(storage.getItem(this.EP_ALIAS_STORE) || "null");
        if (d && d.v === 1 && d.items && typeof d.items === "object" && !Array.isArray(d.items)) return d;
      } catch (_) { /* unreadable: start again */ }
      return { v: 1, items: {} };
    },
    _writeAliasStore(storeObj) {
      const storage = getStore();
      if (!storage || typeof storage.setItem !== "function" || !storeObj || !storeObj.items) return;
      const now = nowFn();
      for (const [k, v] of Object.entries(storeObj.items)) {
        if (!v || now - Number(v.at || 0) > this.EP_ALIAS_TTL) delete storeObj.items[k];
      }
      const keys = Object.keys(storeObj.items);
      if (keys.length > this.EP_ALIAS_MAX) {
        keys.sort((a, b) => (Number(storeObj.items[a].at) || 0) - (Number(storeObj.items[b].at) || 0))
          .slice(0, keys.length - this.EP_ALIAS_MAX)
          .forEach((k) => delete storeObj.items[k]);
      }
      try {
        storage.setItem(this.EP_ALIAS_STORE, JSON.stringify(storeObj));
      } catch (_) {
        const rest = Object.keys(storeObj.items).sort((a, b) => (Number(storeObj.items[a].at) || 0) - (Number(storeObj.items[b].at) || 0));
        rest.slice(0, Math.ceil(rest.length / 2)).forEach((k) => delete storeObj.items[k]);
        try { storage.setItem(this.EP_ALIAS_STORE, JSON.stringify(storeObj)); } catch (_) { /* works without it */ }
      }
    },
    _aliasEntry(saved) {
      const strs = (a) => (Array.isArray(a) ? a.filter((t) => typeof t === "string" && t) : []);
      const epMap = {};
      if (saved && saved.episodes && typeof saved.episodes === "object") {
        for (const [k, v] of Object.entries(saved.episodes)) { const t = strs(v); if (t.length) epMap[k] = t; }
      }
      return {
        at: Number(saved && saved.at) || 0,
        shows: strs(saved && saved.shows),
        episodes: epMap,
        langs: strs(saved && saved.langs),
        attempted: strs(saved && saved.attempted),
        aligned: !!(saved && saved.aligned === true),
        alignChecked: !!(saved && saved.alignChecked === true),
        alignSig: typeof (saved && saved.alignSig) === "string" ? saved.alignSig : "",
      };
    },
    _seasonMetaSig(metaVideos, season) {
      const s = Number(season) || 0;
      const mv = (Array.isArray(metaVideos) ? metaVideos : [])
        .filter((v) => v && typeof v === "object" && Number(v.season) === s && Number(v.episode) > 0)
        .sort((a, b) => Number(a.episode) - Number(b.episode));
      if (!mv.length) return "";
      const raw = mv.map((v) => `${Number(v.episode)}:${String(v.released || v.firstAired || "").slice(0, 10)}:${String(v.title || v.name || "").trim().toLowerCase().slice(0, 40)}`).join("|");
      let h = 2166136261;
      for (let i = 0; i < raw.length; i++) { h ^= raw.charCodeAt(i); h = Math.imul(h, 16777619); }
      return `${mv.length}:${(h >>> 0).toString(36)}`;
    },
    _aliasRemember(key, entry) {
      this.aliasCache.delete(key);
      this.aliasCache.set(key, entry);
      while (this.aliasCache.size > this.EP_ALIAS_MEM_MAX) this.aliasCache.delete(this.aliasCache.keys().next().value);
    },
    _aliasLatest(key) {
      const now = nowFn();
      const mem = this.aliasCache.get(key);
      if (mem && !mem.miss && now - mem.at <= this.EP_ALIAS_TTL) return mem;
      const saved = this._readAliasStore().items[key];
      return saved && now - Number(saved.at || 0) <= this.EP_ALIAS_TTL ? this._aliasEntry(saved) : null;
    },
    cachedEpisodeAliases(imdbId, season, metaVideos = null) {
      const id = String(imdbId || "");
      const s = Number(season) || 0;
      if (!/^tt[0-9]+$/.test(id) || s <= 0) return null;
      const key = `${id}:${s}`;
      const now = nowFn();
      const applySig = (entry) => {
        if (!entry || !entry.aligned || !Array.isArray(metaVideos)) return entry;
        const sig = this._seasonMetaSig(metaVideos, s);
        if (!sig) return entry;
        return entry.alignSig === sig ? entry : { ...entry, aligned: false };
      };
      const mem = this.aliasCache.get(key);
      if (mem) {
        if (mem.miss ? now - mem.at <= this.EP_ALIAS_MISS_TTL : now - mem.at <= this.EP_ALIAS_TTL) return mem.miss ? null : applySig(mem);
        this.aliasCache.delete(key);
      }
      const saved = this._readAliasStore().items[key];
      if (saved && now - Number(saved.at || 0) <= this.EP_ALIAS_TTL) {
        const entry = this._aliasEntry(saved);
        this._aliasRemember(key, entry);
        return applySig(entry);
      }
      this._aliasRemember(key, { miss: true, at: now });
      return null;
    },
    trimEpisodeAliases() {
      const st = this._readAliasStore();
      const keys = Object.keys(st.items).sort((a, b) => (Number(st.items[a] && st.items[a].at) || 0) - (Number(st.items[b] && st.items[b].at) || 0));
      const drop = keys.slice(0, Math.ceil(keys.length / 2));
      drop.forEach((k) => delete st.items[k]);
      this._writeAliasStore(st);
      this.aliasCache.clear();
      return drop.length;
    },
    clearEpisodeAliases() {
      this.aliasGen = (this.aliasGen || 0) + 1;
      this.aliasCache.clear();
      this.aliasPending.clear();
      this.filmYearCache.clear();
      this.filmYearPending.clear();
      this.titleIdCache.clear();
      this.titleIdPending.clear();
      this.aliasFail.clear();
      this.showTranslationsCache.clear();
      try {
        const storage = getStore();
        if (storage && typeof storage.removeItem === "function") {
          storage.removeItem(this.EP_ALIAS_STORE);
          storage.removeItem(this.FILM_YEAR_STORE);
          storage.removeItem(this.TITLE_ID_STORE);
        }
      } catch (_) { /* unavailable */ }
    },
    _parseFilmYear(raw) {
      if (typeof raw === "number") return raw >= 1900 && raw <= 2099 ? Math.trunc(raw) : 0;
      const m = /(19\d\d|20\d\d)/.exec(String(raw || ""));
      return m ? Number(m[1]) : 0;
    },
    _readFilmYearStore() {
      const storage = getStore();
      if (!storage || typeof storage.getItem !== "function") return { v: 1, items: {} };
      try {
        const d = JSON.parse(storage.getItem(this.FILM_YEAR_STORE) || "null");
        if (d && d.v === 1 && d.items && typeof d.items === "object" && !Array.isArray(d.items)) return d;
      } catch (_) { /* unreadable */ }
      return { v: 1, items: {} };
    },
    _writeFilmYearStore(storeObj) {
      const storage = getStore();
      if (!storage || typeof storage.setItem !== "function" || !storeObj || !storeObj.items) return;
      const now = nowFn();
      for (const [k, v] of Object.entries(storeObj.items)) {
        if (!v || now - Number(v.at || 0) > this.FILM_YEAR_TTL) delete storeObj.items[k];
      }
      const keys = Object.keys(storeObj.items);
      if (keys.length > this.FILM_YEAR_MAX) {
        keys.sort((a, b) => (Number(storeObj.items[a].at) || 0) - (Number(storeObj.items[b].at) || 0))
          .slice(0, keys.length - this.FILM_YEAR_MAX)
          .forEach((k) => delete storeObj.items[k]);
      }
      try { storage.setItem(this.FILM_YEAR_STORE, JSON.stringify(storeObj)); } catch (_) { /* works in memory */ }
    },
    _filmYearRememberMem(id, entry) {
      this.filmYearCache.delete(id);
      this.filmYearCache.set(id, entry);
      while (this.filmYearCache.size > this.FILM_YEAR_MAX) this.filmYearCache.delete(this.filmYearCache.keys().next().value);
    },
    // Record an authoritative original release year (TMDB / Vera Catalog) for a movie IMDb ID.
    rememberFilmYear(imdbId, rawYear, { persist = true } = {}) {
      const id = String(imdbId || "");
      const year = this._parseFilmYear(rawYear);
      if (!/^tt[0-9]+$/.test(id) || !year) return 0;
      const now = nowFn();
      const prev = this.filmYearCache.get(id);
      if (prev && !prev.miss && prev.year === year && now - prev.at <= this.FILM_YEAR_TTL / 2) return year;
      this._filmYearRememberMem(id, { year, at: now });
      if (persist) {
        const st = this._readFilmYearStore();
        st.items[id] = { y: year, at: now };
        this._writeFilmYearStore(st);
      }
      return year;
    },
    // Batch-record original release years with a single localStorage write (avoids O(N) synchronous rewrites in enrichBatch/seedImdbIds).
    rememberFilmYears(pairs) {
      if (!Array.isArray(pairs) || !pairs.length) return 0;
      const now = nowFn();
      let st = null;
      let count = 0;
      for (const pair of pairs) {
        const id = String((pair && pair[0]) || "");
        const year = this._parseFilmYear(pair && pair[1]);
        if (!/^tt[0-9]+$/.test(id) || !year) continue;
        const prev = this.filmYearCache.get(id);
        if (prev && !prev.miss && prev.year === year && now - prev.at <= this.FILM_YEAR_TTL / 2) continue;
        this._filmYearRememberMem(id, { year, at: now });
        if (!st) st = this._readFilmYearStore();
        st.items[id] = { y: year, at: now };
        count++;
      }
      if (st && count > 0) this._writeFilmYearStore(st);
      return count;
    },
    cachedFilmYear(imdbId) {
      const id = String(imdbId || "");
      if (!/^tt[0-9]+$/.test(id)) return 0;
      const now = nowFn();
      const mem = this.filmYearCache.get(id);
      if (mem) {
        const ttl = mem.miss ? this.FILM_YEAR_MISS_TTL : this.FILM_YEAR_TTL;
        if (now - mem.at <= ttl) return mem.miss ? 0 : mem.year;
        this.filmYearCache.delete(id);
      }
      const saved = this._readFilmYearStore().items[id];
      const y = saved ? this._parseFilmYear(saved.y) : 0;
      if (y && now - Number(saved.at || 0) <= this.FILM_YEAR_TTL) {
        this._filmYearRememberMem(id, { year: y, at: Number(saved.at) || now });
        return y;
      }
      return 0;
    },
    async warmFilmYear(imdbId) {
      const id = String(imdbId || "");
      if (!/^tt[0-9]+$/.test(id)) return 0;
      const hit = this.cachedFilmYear(id);
      if (hit) return hit;
      const mem = this.filmYearCache.get(id);
      if (mem && mem.miss && nowFn() - mem.at <= this.FILM_YEAR_MISS_TTL) return 0;
      if (this.filmYearPending.has(id)) return this.filmYearPending.get(id);
      const gen = this.aliasGen || 0;
      const run = (async () => {
        let year = 0;
        if (hasTmdbKey()) {
          try {
            const found = await this.tmdbFind(id);
            const mv = found && Array.isArray(found.movie_results) ? found.movie_results[0] : null;
            year = this._parseFilmYear(mv && mv.release_date);
          } catch (_) { /* fall back to catalog */ }
        }
        if (!year && catalogFilmYear) {
          try { year = this._parseFilmYear(await catalogFilmYear(id)); } catch (_) { /* offline */ }
        }
        if ((this.aliasGen || 0) !== gen) return 0;
        if (year) return this.rememberFilmYear(id, year);
        this._filmYearRememberMem(id, { miss: true, at: nowFn() });
        return 0;
      })().finally(() => { this.filmYearPending.delete(id); });
      this.filmYearPending.set(id, run);
      return run;
    },
    _readTitleIdStore() {
      const storage = getStore();
      if (!storage || typeof storage.getItem !== "function") return { v: 1, items: {} };
      try {
        const d = JSON.parse(storage.getItem(this.TITLE_ID_STORE) || "null");
        if (d && d.v === 1 && d.items && typeof d.items === "object" && !Array.isArray(d.items)) return d;
      } catch (_) { /* unreadable */ }
      return { v: 1, items: {} };
    },
    _writeTitleIdStore(storeObj) {
      const storage = getStore();
      if (!storage || typeof storage.setItem !== "function" || !storeObj || !storeObj.items) return;
      const now = nowFn();
      for (const [k, v] of Object.entries(storeObj.items)) {
        if (!v || now - Number(v.at || 0) > this.TITLE_ID_TTL) delete storeObj.items[k];
      }
      const keys = Object.keys(storeObj.items);
      if (keys.length > this.TITLE_ID_MAX) {
        keys.sort((a, b) => (Number(storeObj.items[a].at) || 0) - (Number(storeObj.items[b].at) || 0))
          .slice(0, keys.length - this.TITLE_ID_MAX)
          .forEach((k) => delete storeObj.items[k]);
      }
      try { storage.setItem(this.TITLE_ID_STORE, JSON.stringify(storeObj)); } catch (_) { /* works in memory */ }
    },
    _titleIdRememberMem(id, entry) {
      this.titleIdCache.delete(id);
      this.titleIdCache.set(id, entry);
      while (this.titleIdCache.size > this.TITLE_ID_MAX) this.titleIdCache.delete(this.titleIdCache.keys().next().value);
    },
    _normalizeTitleIdentity(raw) {
      if (!raw || typeof raw !== "object") return null;
      const year = this._parseFilmYear(raw.year || raw.releaseDate || raw.y);
      const runtime = Number(raw.runtime || raw.rt) > 0 ? Math.trunc(Number(raw.runtime || raw.rt)) : 0;
      const net = typeof (raw.net) === "string" ? raw.net.trim().slice(0, 60) : "";
      const status = typeof (raw.status || raw.st) === "string" ? String(raw.status || raw.st).trim().slice(0, 24) : "";
      const rawNs = Array.isArray(raw.namesakes) ? raw.namesakes : (Array.isArray(raw.ns) ? raw.ns : null);
      if (!rawNs) return null;
      const namesakes = [];
      for (const n of rawNs.slice(0, 10)) {
        if (!n || typeof n !== "object") continue;
        const ny = this._parseFilmYear(n.year || n.y);
        const nid = typeof n.id === "string" ? n.id.trim().slice(0, 24) : "";
        const nrt = Number(n.runtime || n.rt) > 0 ? Math.trunc(Number(n.runtime || n.rt)) : 0;
        const nnet = typeof n.net === "string" ? n.net.trim().slice(0, 60) : "";
        if (ny || nid) namesakes.push({ id: nid, year: ny, runtime: nrt, net: nnet });
      }
      return { year, runtime, net, status, namesakes };
    },
    rememberTitleIdentity(imdbId, raw, { persist = true } = {}) {
      const id = String(imdbId || "");
      if (!/^tt[0-9]+$/.test(id)) return null;
      const norm = this._normalizeTitleIdentity(raw);
      if (!norm) return null;
      const now = nowFn();
      this._titleIdRememberMem(id, { data: norm, at: now });
      if (persist) {
        const st = this._readTitleIdStore();
        st.items[id] = {
          y: norm.year,
          rt: norm.runtime,
          net: norm.net,
          st: norm.status,
          ns: norm.namesakes.map((n) => ({ id: n.id, y: n.year, rt: n.runtime, net: n.net })),
          at: now,
        };
        this._writeTitleIdStore(st);
      }
      return norm;
    },
    cachedTitleIdentity(imdbId) {
      const id = String(imdbId || "");
      if (!/^tt[0-9]+$/.test(id)) return null;
      const now = nowFn();
      const mem = this.titleIdCache.get(id);
      if (mem) {
        const ttl = mem.miss ? this.TITLE_ID_MISS_TTL : this.TITLE_ID_TTL;
        if (now - mem.at <= ttl) return mem.miss ? null : mem.data;
        this.titleIdCache.delete(id);
      }
      const saved = this._readTitleIdStore().items[id];
      if (saved && now - Number(saved.at || 0) <= this.TITLE_ID_TTL) {
        const norm = this._normalizeTitleIdentity(saved);
        if (norm) {
          this._titleIdRememberMem(id, { data: norm, at: Number(saved.at) || now });
          return norm;
        }
      }
      return null;
    },
    async warmTitleIdentity(imdbId, media = "tv") {
      const id = String(imdbId || "");
      if (!/^tt[0-9]+$/.test(id) || !catalogTitleIdentity) return null;
      const hit = this.cachedTitleIdentity(id);
      if (hit) return hit;
      const mem = this.titleIdCache.get(id);
      if (mem && mem.miss && nowFn() - mem.at <= this.TITLE_ID_MISS_TTL) return null;
      if (this.titleIdPending.has(id)) return this.titleIdPending.get(id);
      const gen = this.aliasGen || 0;
      const run = (async () => {
        let info = null;
        try { info = await catalogTitleIdentity(media === "movie" ? "movie" : "tv", id); } catch (_) { info = null; }
        if ((this.aliasGen || 0) !== gen) return null;
        if (info && Array.isArray(info.namesakes)) {
          if (media === "movie" && (info.year || info.releaseDate)) {
            this.rememberFilmYear(id, info.releaseDate || info.year);
          }
          return this.rememberTitleIdentity(id, info);
        }
        this._titleIdRememberMem(id, { miss: true, at: nowFn() });
        return null;
      })().finally(() => { this.titleIdPending.delete(id); });
      this.titleIdPending.set(id, run);
      return run;
    },
    async _showTranslations(tvId) {
      if (this.showTranslationsCache.has(tvId)) return this.showTranslationsCache.get(tvId);
      const gen = this.aliasGen || 0;
      let tr = null;
      try { tr = await tmdbGet(`tv/${tvId}/translations`); } catch (_) { return null; }
      if (!tr || !Array.isArray(tr.translations)) return null;
      const rows = [];
      for (const r of tr.translations) {
        const lang = String((r && r.iso_639_1) || "").toLowerCase();
        const name = String((r && r.data && r.data.name) || "").trim().slice(0, 200);
        if (lang && name && !rows.some((x) => x.lang === lang && x.name === name)) rows.push({ lang, name });
      }
      if ((this.aliasGen || 0) !== gen) return null;
      this.showTranslationsCache.set(tvId, rows);
      while (this.showTranslationsCache.size > 400) this.showTranslationsCache.delete(this.showTranslationsCache.keys().next().value);
      return rows;
    },
    async _tmdbSeason(tvId, season, lang) {
      try {
        const body = await tmdbGet(`tv/${tvId}/season/${season}`, { language: lang });
        return body && Array.isArray(body.episodes) ? { ok: true, episodes: body.episodes } : { ok: false, gone: true };
      } catch (e) {
        return /\(404\)/.test(String((e && e.message) || "")) ? { ok: false, gone: true } : null;
      }
    },
    _seasonAligned(metaVideos, tmdbEpisodes, englishEpisodes) {
      const st = { eps: Array.isArray(metaVideos) ? metaVideos.length : 0 };
      this.alignStats = st;
      return this._seasonAlignedBy(metaVideos, tmdbEpisodes, englishEpisodes, st);
    },
    async _seasonAlignedBy(metaVideos, tmdbEpisodes, englishEpisodes, st) {
      const eps = (tmdbEpisodes || []).filter((e) => e && Number(e.episode_number) > 0);
      if (!metaVideos.length || eps.length !== metaVideos.length) return false;
      const byNum = new Map(eps.map((e) => [Number(e.episode_number), e]));
      if (byNum.size !== eps.length) return false;
      const seenMeta = new Set(metaVideos.map((v) => Number(v.episode)));
      if (seenMeta.size !== metaVideos.length) return false;
      const pairs = metaVideos.map((v) => [v, byNum.get(Number(v.episode))]).filter(([, e]) => e);
      if (pairs.length !== metaVideos.length) return false;
      const dateOf = (v) => Date.parse(v.released || v.firstAired || "") || 0;
      const dated = pairs.filter(([v, e]) => dateOf(v) && Date.parse(e.air_date || ""));
      const closeEps = new Set();
      const undatedEps = new Set(dated.length ? pairs.filter((p) => !dated.includes(p)).map(([v]) => Number(v.episode)) : []);
      const mismatchEps = new Set(dated.filter(([v, e]) => Math.abs(dateOf(v) - Date.parse(e.air_date)) > 3 * 86400000).map(([v]) => Number(v.episode)));
      st.dated = dated.length;
      st.undated = undatedEps.size;
      st.dateMismatched = mismatchEps.size;
      let needTitleCheck = true;
      if (dated.length) {
        const close = dated.filter(([v, e]) => Math.abs(dateOf(v) - Date.parse(e.air_date)) <= 3 * 86400000).length;
        if (close * 2 < dated.length) return false;
        const markClose = (list) => {
          const sorted = list.slice().sort((a, b) => a[1] - b[1]);
          for (let i = 1; i < sorted.length; i++) {
            if (sorted[i][1] - sorted[i - 1][1] <= 3 * 86400000) {
              closeEps.add(sorted[i - 1][0]);
              closeEps.add(sorted[i][0]);
            }
          }
        };
        markClose(dated.map(([v, e]) => [Number(v.episode), Date.parse(e.air_date)]));
        markClose(dated.map(([v]) => [Number(v.episode), dateOf(v)]));
        needTitleCheck = closeEps.size > 0 || undatedEps.size > 0 || mismatchEps.size > 0;
      }
      if (!needTitleCheck) return true;
      const enRes = await englishEpisodes();
      if (enRes && enRes.transient) return null;
      const en = Array.isArray(enRes) ? enRes : (enRes && enRes.ok && Array.isArray(enRes.episodes) ? enRes.episodes : null);
      if (!en) return false;
      const enByNum = new Map(en.filter((e) => e && Number(e.episode_number) > 0).map((e) => [Number(e.episode_number), e]));
      const norm = (t) => String(t || "").normalize("NFKD").replace(/\p{M}+/gu, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
      const generic = (t) => !t || /^(?:episode|ep|chapter|part|pilot)(?: \d+)?$/.test(t);
      const titlesMatch = (a, b) => a === b || (a.length >= 4 && b.length >= 4 && (a.includes(b) || b.includes(a)));
      const metaNorms = new Map();
      for (const v of metaVideos) {
        const n = norm(v.title || v.name);
        if (!generic(n)) metaNorms.set(Number(v.episode), n);
      }
      let compared = 0, same = 0;
      const corroborated = new Set();
      for (const v of metaVideos) {
        const epNum = Number(v.episode);
        const e = enByNum.get(epNum);
        const a = metaNorms.get(epNum) || "";
        const b = norm(e && e.name);
        if (!a || generic(b)) continue;
        compared++;
        st.compared = compared;
        if (titlesMatch(a, b)) {
          same++;
          st.matched = same;
          if (mismatchEps.has(epNum)) corroborated.add(epNum);
        } else {
          if (closeEps.has(epNum) || undatedEps.has(epNum) || mismatchEps.has(epNum)) return false;
          for (const [otherEp, otherTitle] of metaNorms) {
            if (otherEp !== epNum && titlesMatch(otherTitle, b)) return false;
          }
        }
      }
      for (const n of mismatchEps) if (!corroborated.has(n)) return false;
      if (dated.length && !closeEps.size) return true;
      return compared > 0 && (compared <= 4 ? same === compared : same * 2 >= compared);
    },
    _aliasTrace(key, info) {
      try {
        const fn = getLog();
        if (!fn) return;
        const sig = JSON.stringify(info);
        const seen = this.aliasTraceSeen || (this.aliasTraceSeen = new Map());
        if (seen.get(key) === sig) return;
        seen.delete(key);
        seen.set(key, sig);
        while (seen.size > 40) seen.delete(seen.keys().next().value);
        fn("[vera:aliases]", { id: key, ...info });
      } catch (_) { /* a trace never stands in the way */ }
    },
    _aliasBackedOff(k) {
      const until = this.aliasFail.get(k);
      if (until === undefined) return false;
      if (nowFn() < until) return true;
      this.aliasFail.delete(k);
      return false;
    },
    _aliasBackoff(k) {
      this.aliasFail.delete(k);
      this.aliasFail.set(k, nowFn() + this.ALIAS_FAIL_TTL);
      while (this.aliasFail.size > this.ALIAS_FAIL_MAX) this.aliasFail.delete(this.aliasFail.keys().next().value);
    },
    async warmEpisodeAliases(imdbId, season, languages = [], metaVideos = null) {
      const id = String(imdbId || "");
      const s = Number(season) || 0;
      if (!hasTmdbKey() || !/^tt[0-9]+$/.test(id) || s <= 0) return null;
      const wantLangs = [...new Set((Array.isArray(languages) ? languages : []).filter((l) => typeof l === "string" && /^[a-z]{2}(?:-[A-Z]{2})?$/.test(l)))].slice(0, 4);
      const mv = (Array.isArray(metaVideos) ? metaVideos : []).filter((v) => v && typeof v === "object" && Number(v.season) === s && Number(v.episode) > 0);
      const metaSig = mv.length ? this._seasonMetaSig(mv, s) : "";
      const key = `${id}:${s}`;
      const existing = this.cachedEpisodeAliases(id, s);
      if (this._aliasBackedOff(`${key}|find`)) {
        this._aliasTrace(key, { langs: wantLangs, skip: "backoff" });
        return existing;
      }
      const have = existing || this._aliasEntry(null);
      const missing = wantLangs.filter((l) => !have.langs.includes(l) && !have.attempted.includes(l) && !this._aliasBackedOff(`${key}|lang:${l}`));
      const needAlign = mv.length > 0 && (!have.alignChecked || have.alignSig !== metaSig) && (missing.length > 0 || have.langs.length > 0) &&
        !this._aliasBackedOff(`${key}|align:${metaSig}`);
      if (!missing.length && !needAlign) {
        const backedOff = wantLangs.filter((l) => !have.langs.includes(l) && !have.attempted.includes(l));
        if (backedOff.length) this._aliasTrace(key, { langs: wantLangs, skip: "backoff", backedOff });
        return existing;
      }
      const pKey = `${key}|${missing.join(",")}|${needAlign ? `align:${metaSig}` : ""}`;
      if (this.aliasPending.has(pKey)) return this.aliasPending.get(pKey);
      const gen = this.aliasGen || 0;
      const run = (async () => {
        try {
          const found = await this.tmdbFind(id);
          if ((this.aliasGen || 0) !== gen) return null;
          const tv = found && Array.isArray(found.tv_results) && found.tv_results[0];
          const seasons = new Map();
          let translations = null, alignment = null;
          if (tv && tv.id) {
            const [tr] = await Promise.all([
              missing.length ? this._showTranslations(tv.id) : null,
              ...missing.map(async (lang) => { seasons.set(lang, await this._tmdbSeason(tv.id, s, lang)); }),
            ]);
            if ((this.aliasGen || 0) !== gen) return null;
            translations = tr;
            if (needAlign) {
              let base = [...seasons.values()].find((r) => r && r.ok);
              let english = seasons.get("en-US");
              if (!base) {
                if ((this.aliasGen || 0) !== gen) return null;
                english = english || await this._tmdbSeason(tv.id, s, "en-US");
                if ((this.aliasGen || 0) !== gen) return null;
                base = english && english.ok ? english : null;
              }
              if (base) {
                const alignStats = { eps: mv.length };
                alignment = await this._seasonAlignedBy(mv, base.episodes, async () => {
                  if ((this.aliasGen || 0) !== gen) return { transient: true };
                  if (english === undefined) english = await this._tmdbSeason(tv.id, s, "en-US");
                  if ((this.aliasGen || 0) !== gen) return { transient: true };
                  if (english === null) return { transient: true };
                  return english;
                }, alignStats);
                this.alignStats = alignStats;
                this._aliasTrace(key, { langs: wantLangs, missing, align: alignment === true ? "aligned" : alignment === false ? "unaligned" : "transient", ...alignStats });
              } else {
                this._aliasTrace(key, { langs: wantLangs, missing, align: "noSeason" });
              }
            }
          } else if (found) {
            for (const lang of missing) seasons.set(lang, { ok: false, gone: true });
          }
          const latest = this._aliasLatest(key) || this._aliasEntry(null);
          const shows = new Set(latest.shows);
          if (tv) {
            const keepLangs = new Set(["en", String(tv.original_language || "").toLowerCase(), ...wantLangs.map((l) => l.slice(0, 2))]);
            for (const nm of [tv.name, tv.original_name]) if (typeof nm === "string" && nm.trim()) shows.add(nm.trim());
            for (const r of translations || []) if (keepLangs.has(r.lang)) shows.add(r.name);
          }
          const epMap = {};
          for (const [k, v] of Object.entries(latest.episodes)) epMap[k] = new Set(v);
          const langs = new Set(latest.langs);
          const attempted = new Set(latest.attempted);
          const numbered = (t) => /^\s*(?:\p{L}+\.?\s*)?#?\d+\s*$/u.test(t) || /^\s*第?\s*\d+\s*[話话集화회]\s*$/u.test(t);
          for (const [lang, res] of seasons) {
            if (!res) continue;
            attempted.add(lang);
            if (!res.ok) continue;
            let titled = 0;
            for (const ep of res.episodes) {
              const num = Number(ep && ep.episode_number);
              const title = ep && typeof ep.name === "string" ? ep.name.trim().slice(0, 200) : "";
              if (!(num > 0) || !title || numbered(title)) continue;
              const vid = `${id}:${s}:${num}`;
              (epMap[vid] || (epMap[vid] = new Set())).add(title);
              titled++;
            }
            if (titled) langs.add(lang);
          }
          const checked = alignment !== null;
          if ((this.aliasGen || 0) === gen) {
            if (!found) this._aliasBackoff(`${key}|find`);
            else if (tv && tv.id) for (const lang of missing) if (!seasons.get(lang)) this._aliasBackoff(`${key}|lang:${lang}`);
            if (needAlign && !checked) this._aliasBackoff(`${key}|align:${metaSig}`);
          }
          const merged = {
            at: nowFn(),
            shows: [...shows],
            episodes: Object.fromEntries(Object.entries(epMap).map(([k, set]) => [k, [...set]])),
            langs: [...langs],
            attempted: [...attempted],
            aligned: checked ? alignment === true : latest.aligned,
            alignChecked: checked || latest.alignChecked,
            alignSig: checked ? metaSig : latest.alignSig,
          };
          if ((this.aliasGen || 0) !== gen) return null;
          this._aliasTrace(key, { langs: wantLangs, saved: merged.langs, attempted: merged.attempted.length, aligned: merged.aligned !== false, alignChecked: !!merged.alignChecked, show: !!tv });
          this._aliasRemember(key, merged);
          const st = this._readAliasStore();
          st.items[key] = merged;
          this._writeAliasStore(st);
          return merged;
        } catch (_) {
          if ((this.aliasGen || 0) === gen) this._aliasBackoff(`${key}|find`);
          return existing;
        } finally {
          if (this.aliasPending.get(pKey) === run) this.aliasPending.delete(pKey);
        }
      })();
      this.aliasPending.set(pKey, run);
      return run;
    },
  };
}
