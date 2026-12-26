// Vera: single injected host port for vera/reco/* (ADR-0004).
// Isolates every plugin global (store, localStorage, viewers, restrict, settings, apiKey, core, fetch, log,
// forYou, stats, hero, cloudSync, veraStremio, viewerLibrary, viewerProgress, addonServes, CATALOG_ENDPOINT)
// behind one explicit port so reco factories stay pure and directly testable in ESM without node:vm.

// Effective positive numeric age cap from legacy/synced viewer shapes (`kids` and/or `maxAge`).
// Takes the strictest (minimum) positive numeric cap when both are present; ignores boolean flags here.
export function viewerAgeCap(viewer) {
  if (!viewer || typeof viewer !== "object") return 0;
  const k = typeof viewer.kids === "boolean" ? 0 : Number(viewer.kids);
  const m = typeof viewer.maxAge === "boolean" ? 0 : Number(viewer.maxAge);
  const hasK = Number.isFinite(k) && k > 0;
  const hasM = Number.isFinite(m) && m > 0;
  if (hasK && hasM) return Math.min(k, m);
  if (hasK) return k;
  if (hasM) return m;
  return 0;
}

export function viewerKidsAge(viewer, restrictAge = 0) {
  const rNum = typeof restrictAge === "boolean" ? 0 : Number(restrictAge);
  const fromRestrict = Number.isFinite(rNum) && rNum > 0 ? rNum : 0;
  const fromViewer = viewerAgeCap(viewer);
  if (fromRestrict > 0 && fromViewer > 0) return Math.min(fromRestrict, fromViewer);
  return fromRestrict || fromViewer;
}

export function viewerIsRestricted(viewer, restrictAge = 0) {
  return !!(viewer && viewer.kids) || viewerKidsAge(viewer, restrictAge) > 0;
}

export function isAdultMetaRow(row) {
  if (!row || typeof row !== "object") return false;
  if (row.adult === true || row.isAdult === true) return true;
  if (row.behaviorHints && typeof row.behaviorHints === "object" && row.behaviorHints.adult === true) return true;
  // (TheTVDB and TMDB give a title's genres as { id, name })
  if (Array.isArray(row.genres) && row.genres.some((g) => /^(?:adult|hentai|porn|xxx)$/i.test(String((g && typeof g === "object" ? g.name : g) || "").trim()))) return true;
  if (/^(?:xxx|rx)$/i.test(String(row.certification || row.rated || "").trim())) return true;
  return false;
}

export function audiencePolicyKey({ viewerId = "", stremioId = "", isKids = false, kidsAge = 0, allowAdult = false } = {}) {
  const age = Number.isFinite(Number(kidsAge)) && Number(kidsAge) > 0 ? Number(kidsAge) : 0;
  const restricted = !!isKids || age > 0;
  const effAdult = !restricted && allowAdult === true;
  return `${viewerId || ""}|${stremioId || ""}|${restricted ? 1 : 0}|${age}|${effAdult ? 1 : 0}`;
}

export function createPluginHost(overrides = {}) {
  const host = {
    __isVeraHost: true,
    storage: {
      get(key, fallback = null) {
        return typeof store !== "undefined" && store && typeof store.get === "function"
          ? store.get(key, fallback)
          : fallback;
      },
      set(key, value) {
        if (typeof store !== "undefined" && store && typeof store.set === "function") {
          store.set(key, value);
        }
      },
      setAt(key, value, t) {
        if (typeof store !== "undefined" && store && typeof store.put === "function") {
          const was = store.data && store.data[key];
          const nextT = Math.max(Number(t) || 0, ((was && Number(was.t)) || 0) + 1);
          store.put(key, { t: nextT, v: value });
          if (typeof cloudSync !== "undefined" && cloudSync && typeof cloudSync.changed === "function") {
            cloudSync.changed(key);
          }
        } else {
          this.set(key, value);
        }
      },
      // Fail-closed durability check: true ONLY when signed in with sync enabled, no sync in flight (cloudSync.run
      // removes keys from `dirty` before the async POST), at least one sync has completed for this account, and the
      // key is not dirty, held for quota/size, or unknown. Proved in SyncPruneSpec.lean.
      isSynced(key) {
        if (typeof cloudSync === "undefined" || !cloudSync || typeof cloudSync.on !== "function" || typeof cloudSync.auth !== "function") return false;
        if (!cloudSync.on() || cloudSync.busy) return false;
        const auth = cloudSync.auth();
        if (!auth || !auth.id || !(cloudSync.lastOk > 0) || cloudSync.lastOkAccount !== auth.id) return false;
        if (cloudSync.dirty instanceof Set && cloudSync.dirty.has(key)) return false;
        if (cloudSync.noRoom instanceof Set && cloudSync.noRoom.has(key)) return false;
        if (cloudSync.tooBig instanceof Map && cloudSync.tooBig.has(key)) return false;
        if (cloudSync.unknownKeys instanceof Set && cloudSync.unknownKeys.has(key)) return false;
        return true;
      },
      flush() {
        if (typeof store !== "undefined" && store && typeof store.flush === "function") {
          store.flush();
        }
      },
      data() {
        return typeof store !== "undefined" && store && store.data && typeof store.data === "object"
          ? store.data
          : null;
      },
    },
    local: {
      getItem(key) {
        try { return typeof localStorage !== "undefined" && localStorage ? localStorage.getItem(key) : null; } catch (_) { return null; }
      },
      setItem(key, value) {
        if (typeof localStorage !== "undefined" && localStorage) localStorage.setItem(key, value);
      },
      removeItem(key) {
        try { if (typeof localStorage !== "undefined" && localStorage) localStorage.removeItem(key); } catch (_) { /* ignore */ }
      },
    },
    viewer: {
      current() {
        return typeof viewers !== "undefined" && viewers && typeof viewers.current === "function"
          ? viewers.current()
          : null;
      },
      key(name) {
        return typeof viewers !== "undefined" && viewers && typeof viewers.key === "function"
          ? viewers.key(name)
          : null;
      },
      kidsAge() {
        const cur = this.current();
        const fromRestrict = typeof restrict !== "undefined" && restrict && typeof restrict.kidsAge === "function"
          ? (Number(restrict.kidsAge()) || 0)
          : 0;
        return viewerKidsAge(cur, fromRestrict);
      },
      isKids() {
        const cur = this.current();
        const fromRestrict = typeof restrict !== "undefined" && restrict && typeof restrict.kidsAge === "function"
          ? (Number(restrict.kidsAge()) || 0)
          : 0;
        return viewerIsRestricted(cur, fromRestrict);
      },
      isHidden(type, id) {
        return typeof restrict !== "undefined" && restrict && typeof restrict.isHidden === "function"
          ? !!restrict.isHidden(type, id)
          : false;
      },
      // Per-profile 18+ opt-in (local to this device + viewer). Kids profiles and age caps always refuse.
      allowAdult() {
        if (this.isKids() || this.kidsAge() > 0) return false;
        const key = this.key("adultContent");
        return !!(key && host.storage.get(key, false) === true);
      },
      setAllowAdult(on) {
        const yes = on === true;
        if (yes && (this.isKids() || this.kidsAge() > 0)) return false;
        const key = this.key("adultContent");
        if (key) host.storage.set(key, yes);
        return true;
      },
      audienceKey() {
        const cur = this.current();
        const isKids = this.isKids();
        const kidsAge = this.kidsAge();
        return audiencePolicyKey({
          viewerId: (cur && cur.id) || "",
          stremioId: (cur && cur.stremioId) || "",
          isKids,
          kidsAge,
          allowAdult: !isKids && kidsAge <= 0 && this.allowAdult(),
        });
      },
    },
    settings() {
      return typeof settings !== "undefined" && settings && typeof settings === "object" ? settings : {};
    },
    apiKey(name) {
      return typeof apiKey === "function" ? apiKey(name) : "";
    },
    core() {
      return typeof core === "function" ? core() : null;
    },
    fetch(url, init) {
      if (typeof fetch !== "function") return Promise.reject(new Error("fetch unavailable"));
      return fetch(url, init);
    },
    hasFetch() {
      return typeof fetch === "function";
    },
    async tvFetch(url, init, ms) {
      const tv = typeof window !== "undefined" ? window.__dxbiTv : null;
      if (!tv || typeof tv.veraFetch !== "function") return null;
      return Promise.resolve(tv.veraFetch(url, {
        method: (init && init.method) || "GET",
        headers: (init && init.headers) || {},
        body: init && init.body,
      }, ms)).catch(() => null);
    },
    log(...args) {
      if (typeof log === "function") log(...args);
    },
    history() {
      return typeof forYou !== "undefined" && forYou && typeof forYou.history === "function"
        ? (forYou.history() || [])
        : [];
    },
    hasHistory() {
      return typeof forYou !== "undefined" && !!forYou && typeof forYou.history === "function";
    },
    stats: {
      enabled() {
        const s = typeof settings !== "undefined" && settings ? settings : {};
        return typeof stats !== "undefined" && !!stats && !!s.watchStats;
      },
      all() {
        if (typeof stats === "undefined" || !stats) return null;
        if (!stats.data && typeof stats.load === "function") stats.load();
        return stats.data ? (typeof stats.all === "function" ? stats.all() : stats.data) : null;
      },
      rawAll() {
        if (typeof stats === "undefined" || !stats) return null;
        return typeof stats.all === "function" ? stats.all() : stats.data;
      },
      device() {
        try {
          return typeof stats !== "undefined" && stats && typeof stats.device === "function" ? stats.device() : "";
        } catch (_) {
          return "";
        }
      },
    },
    hero() {
      return typeof hero !== "undefined" && hero ? hero : null;
    },
    account() {
      try {
        const a = typeof cloudSync !== "undefined" && cloudSync && typeof cloudSync.auth === "function" ? cloudSync.auth() : null;
        return (a && (a.id || a.self)) || "";
      } catch (_) {
        return "";
      }
    },
    stremio: {
      on() {
        return typeof veraStremio !== "undefined" && !!veraStremio && typeof veraStremio.on === "function" && !!veraStremio.on();
      },
      clearHashSent() {
        if (typeof veraStremio !== "undefined" && veraStremio && veraStremio.hashSent) veraStremio.hashSent = null;
      },
    },
    library: {
      raw(profile) {
        if (typeof viewerLibrary === "undefined" || !viewerLibrary) return new Map();
        return typeof viewerLibrary.raw === "function" ? viewerLibrary.raw(profile) : new Map();
      },
      rawRead(profile) {
        if (typeof viewerLibrary === "undefined" || !viewerLibrary) return new Map();
        if (typeof viewerLibrary._rawRead === "function") return viewerLibrary._rawRead(profile);
        return typeof viewerLibrary.raw === "function" ? viewerLibrary.raw(profile) : new Map();
      },
      on() {
        return typeof viewerLibrary !== "undefined" && !!viewerLibrary && typeof viewerLibrary.on === "function" && !!viewerLibrary.on();
      },
      shared(id) {
        return typeof viewerLibrary !== "undefined" && !!viewerLibrary && typeof viewerLibrary.shared === "function" && !!viewerLibrary.shared(id);
      },
      mine(id) {
        if (typeof viewerLibrary === "undefined" || !viewerLibrary || typeof viewerLibrary.mine !== "function") return true;
        return !!viewerLibrary.mine(id);
      },
      refresh() {
        if (typeof viewerLibrary !== "undefined" && viewerLibrary && typeof viewerLibrary.refresh === "function") {
          viewerLibrary.refresh();
        }
      },
    },
    progress: {
      get(id) {
        return typeof viewerProgress !== "undefined" && viewerProgress && typeof viewerProgress.get === "function"
          ? viewerProgress.get(id)
          : null;
      },
      finished(own) {
        return typeof viewerProgress !== "undefined" && !!viewerProgress && typeof viewerProgress.finished === "function"
          ? !!viewerProgress.finished(own)
          : false;
      },
    },
    addonServes(manifest, resource, type, id) {
      return typeof addonServes === "function" ? addonServes(manifest, resource, type, id) : null;
    },
    catalogEndpoint() {
      return typeof CATALOG_ENDPOINT === "string" ? CATALOG_ENDPOINT : "";
    },
    catalogStaticEndpoint() {
      return typeof CATALOG_STATIC_ENDPOINT === "string" ? CATALOG_STATIC_ENDPOINT : "";
    },
    keep(items, ...rest) {
      if (typeof api !== "undefined" && api && api.phone && typeof api.phone.veraKeep === "function") {
        return api.phone.veraKeep(items, ...rest);
      }
      return null;
    },
    hasKeep() {
      return typeof api !== "undefined" && !!api && !!api.phone && typeof api.phone.veraKeep === "function";
    },
    saveHomeLayout(vid, next) {
      if (typeof homeLayout !== "undefined" && homeLayout && typeof homeLayout.save === "function") {
        homeLayout.save(next);
      } else if (vid) {
        host.storage.set(`homeLayout:${vid}`, next);
      }
    },
  };
  return overrides && typeof overrides === "object" ? { ...host, ...overrides } : host;
}

export function createTestHost(opts = {}) {
  const storeMap = new Map();
  const storeData = {};
  const dirtyKeys = new Set(opts.dirtyKeys || []);
  let syncReady = opts.synced !== false;
  let syncBusy = false;
  if (opts.storageData && typeof opts.storageData === "object") {
    for (const [k, v] of Object.entries(opts.storageData)) {
      storeMap.set(k, v);
      storeData[k] = { v };
    }
  }
  const localMap = new Map(
    Object.entries(opts.localData || {}).map(([k, v]) => [k, typeof v === "string" ? v : JSON.stringify(v)]),
  );
  let curViewer = opts.viewer !== undefined ? opts.viewer : { id: "v1", stremioId: null, kids: false };
  let curKidsAge = Number(opts.kidsAge) || 0;
  const hiddenSet = new Set(opts.hidden || []);
  const settingsObj = { ...(opts.settings || {}) };
  const apiKeys = { ...(opts.apiKeys || {}) };
  const logs = [];
  let flushCount = 0;
  let curHistory = Array.isArray(opts.history) ? opts.history : [];
  const fetchFn = typeof opts.fetch === "function" ? opts.fetch : null;
  const tvFetchFn = typeof opts.tvFetch === "function" ? opts.tvFetch : null;
  const coreObj = opts.core || null;
  let curAccount = String(opts.account || "");
  const libMap = opts.library instanceof Map ? opts.library : new Map(Object.entries(opts.library || {}));

  const host = {
    __isVeraHost: true,
    storage: {
      get(key, fallback = null) { return storeMap.has(key) ? storeMap.get(key) : fallback; },
      set(key, value) {
        if (value === null || value === undefined) {
          storeMap.delete(key);
          storeData[key] = { t: Date.now(), v: value };
        } else {
          storeMap.set(key, value);
          storeData[key] = { t: Date.now(), v: value };
        }
        dirtyKeys.add(key);
      },
      setAt(key, value, t) {
        const was = storeData[key];
        const nextT = Math.max(Number(t) || 0, ((was && Number(was.t)) || 0) + 1);
        if (value === null || value === undefined) storeMap.delete(key);
        else storeMap.set(key, value);
        storeData[key] = { t: nextT, v: value };
        dirtyKeys.add(key);
      },
      isSynced(key) { return syncReady && !syncBusy && !dirtyKeys.has(key); },
      flush() { flushCount += 1; },
      data() { return storeData; },
    },
    local: {
      getItem(key) { return localMap.has(key) ? localMap.get(key) : null; },
      setItem(key, value) { localMap.set(key, String(value)); },
      removeItem(key) { localMap.delete(key); },
    },
    viewer: {
      current() { return curViewer; },
      key(name) { return curViewer ? `${curViewer.id}:${name}` : name; },
      kidsAge() { return viewerKidsAge(curViewer, curKidsAge); },
      isKids() { return viewerIsRestricted(curViewer, curKidsAge); },
      isHidden(type, id) { return hiddenSet.has(`${type}:${id}`) || hiddenSet.has(id); },
      allowAdult() {
        if (this.isKids() || this.kidsAge() > 0) return false;
        const key = this.key("adultContent");
        return !!(key && host.storage.get(key, false) === true);
      },
      setAllowAdult(on) {
        const yes = on === true;
        if (yes && (this.isKids() || this.kidsAge() > 0)) return false;
        const key = this.key("adultContent");
        if (key) host.storage.set(key, yes);
        return true;
      },
      audienceKey() {
        const isKids = this.isKids();
        const kidsAge = this.kidsAge();
        return audiencePolicyKey({
          viewerId: (curViewer && curViewer.id) || "",
          stremioId: (curViewer && curViewer.stremioId) || "",
          isKids,
          kidsAge,
          allowAdult: !isKids && kidsAge <= 0 && this.allowAdult(),
        });
      },
    },
    settings() { return settingsObj; },
    apiKey(name) { return String(apiKeys[name] ?? settingsObj[name] ?? "").trim(); },
    core() { return typeof coreObj === "function" ? coreObj() : coreObj; },
    fetch(url, init) {
      if (!fetchFn) return Promise.reject(new Error("test host fetch not configured"));
      return fetchFn(url, init);
    },
    hasFetch() { return !!fetchFn || !!tvFetchFn; },
    async tvFetch(url, init, ms) {
      return tvFetchFn ? tvFetchFn(url, init, ms) : null;
    },
    log(...args) { logs.push(args); },
    history() { return curHistory; },
    hasHistory() { return opts.hasHistory !== false; },
    stats: {
      enabled() { return !!settingsObj.watchStats && !!opts.stats; },
      all() { return opts.stats && opts.stats.all ? opts.stats.all() : (opts.stats || null); },
      rawAll() { return opts.stats && opts.stats.all ? opts.stats.all() : (opts.stats || null); },
      device() { return String(opts.device || "dev1"); },
    },
    hero() { return opts.hero || null; },
    account() { return curAccount; },
    stremio: {
      on() { return !!opts.stremioOn; },
      clearHashSent() {},
    },
    library: {
      raw() { return libMap; },
      rawRead() { return libMap; },
      on() { return false; },
      shared() { return false; },
      mine() { return true; },
      refresh() {},
    },
    progress: {
      get() { return null; },
      finished() { return false; },
    },
    addonServes: typeof opts.addonServes === "function" ? opts.addonServes : () => null,
    catalogEndpoint() { return String(opts.catalogEndpoint || ""); },
    catalogStaticEndpoint() { return String(opts.catalogStaticEndpoint || ""); },
    keep(items, ...rest) { return typeof opts.keep === "function" ? opts.keep(items, ...rest) : null; },
    hasKeep() { return typeof opts.keep === "function"; },
    saveHomeLayout(vid, next) {
      if (typeof opts.saveHomeLayout === "function") opts.saveHomeLayout(next);
      else if (vid) host.storage.set(`homeLayout:${vid}`, next);
    },
    // Test helpers (never read by production code)
    _store: storeMap,
    _dirty: dirtyKeys,
    _setSynced(v) { syncReady = !!v; },
    _setSyncBusy(v) { syncBusy = !!v; },
    _local: localMap,
    _logs: logs,
    _flushCount() { return flushCount; },
    _setViewer(v, kidsAge = 0) { curViewer = v; curKidsAge = Number(kidsAge) || 0; },
    _setHistory(list) { curHistory = Array.isArray(list) ? list : []; },
    _setAccount(id) { curAccount = String(id || ""); },
    _setApiKey(name, val) { apiKeys[name] = val; },
  };
  return host;
}

export function resolveHost(host) {
  return host && typeof host === "object" ? host : createPluginHost();
}
