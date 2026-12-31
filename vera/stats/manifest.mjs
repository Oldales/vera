// Every vera/stats module, and the VERA block of dxbi.plugin.js it goes into. Imported by vera/sync-modules.mjs and the
// stats tests, so both always load the same files in the same order. Each block name is a marker in dxbi.plugin.js.
//
// STATS_BLOCKS run on every target and end in `veraStats` (STATS_WIRING), before vera/stats/legacy.js: stats.flush()
// may call veraStats, so it has to exist first. The other three keep their own blocks and gates.

export const STATS_BLOCKS = {
  "vera/stats/store": [
    "vera/stats/contract.js",
    "vera/stats/merge.js",
    "vera/stats/rows.js",
    "vera/stats/store.js",
  ],
  "vera/stats/recorder": [
    "vera/stats/finished.js",
    "vera/stats/meta-fetch.js",
    "vera/stats/recorder.js",
    "vera/stats/plays.js",
  ],
  "vera/stats/sync": [
    "vera/stats/queue.js",
    "vera/stats/sync.js",
  ],
  "vera/stats/engine": [
    "vera/stats/series-merge.js",
    "vera/stats/series-merge-client.js",
    "vera/stats/import.js",
    "vera/stats/lists.js",
    "vera/stats/summary.js",
    "vera/stats/history.js",
    "vera/stats/story.js",
  ],
  "vera/stats/api": [
    "vera/stats/opinions.js",
    "vera/stats/api.js",
  ],
};

// One file each: the old stats and the desktop panel on their targets, the phone.* methods in the mobile-only spread.
export const STATS_LEGACY_FILES = ["vera/stats/legacy.js", "vera/stats/desktop.js"];
export const STATS_PHONE_FILE = "vera/stats/phone-bridge.js";

// Joined into tools/profile-sync/worker.js as plain script, before vera/sync/worker/diary.js.
export const STATS_WORKER_FILES = ["vera/stats/contract.js", "vera/stats/merge.js"];

export function statsAllJsFiles() {
  return [...Object.values(STATS_BLOCKS).flat(), ...STATS_LEGACY_FILES, STATS_PHONE_FILE];
}

// The end of the vera/stats/api block. Everything in the host is read when it is used, never while the plugin loads:
// most of these are declared further down.
export const STATS_WIRING = `const veraStats = createVeraStats({
  accountSession: () => accountSession,
  workerTransport: () => workerTransport,
  cloudSync: () => cloudSync,
  settings: () => settings,
  storage: () => store,
  viewers: () => viewers,
  restrict: () => restrict,
  viewerLibrary: () => viewerLibrary,
  libraryOwner: () => veraLibraryOwner(),
  stremio: () => veraStremio,
  stats: () => stats,
  search: () => veraSearch,
  signals: () => veraSignals,
  taste: () => veraTaste,
  watch: () => veraWatch,
  catalog: () => veraCatalog,
  addonServes: (manifest, resource, type, id) => addonServes(manifest, resource, type, id),
  metaUrl: (addon, type, id) => metadataSource.url(addon, "meta", type, id),
  pageState: () => (["board", "search"].includes(currentRoute()) ? core().getState?.(currentRoute()) : null),
  creditsAt: (videoId) => (window.__dxbi?.skipSegmentsCached?.(videoId) || []).find((one) => one?.type === "credits")?.start || 0,
  tmdbKey: () => apiKey("tmdbKey"),
  adultTitleClass: (meta) => veraAdultTitleClass(meta),
  adultStored: (title, marked) => veraAdultStored(title, marked),
  streamAdultMarked: (stream, meta, videoId) => veraStreamAdultMarked(stream, meta, { videoId }),
  adultStreamText: (stream) => veraAdultStreamText(stream),
  // Whether one of these addresses is an 18+ addon's; null when Stremio's core can't say which addons there are
  adultAddons: async (urls) => {
    const addons = (await core().getState("ctx"))?.profile?.addons;
    return Array.isArray(addons) ? addons.some((one) => urls.includes(one?.transportUrl) && veraAdultTitleMarked(one.manifest)) : null;
  },
  fetch: (url, init) => fetch(url, init),
  indexedDB: () => (typeof indexedDB === "undefined" ? null : indexedDB),
  localStorage: () => (typeof localStorage === "undefined" ? null : localStorage),
  now: () => Date.now(),
  dayKey: (date) => dayKey(date),
  log: (...args) => log(...args),
});
accountSession.onAccountSwitch("diary", () => veraStats.accountSwitched());`;

// The end of the vera/reco/wiring block: the likes are made there, long after veraStats.
export const STATS_RATINGS_WIRING = `veraSignals.setRatingListener((change) => veraStats.rated(change));`;
