// Single source of truth for Vera's synced settings keys shared between the plugin (dxbi.plugin.js)
// and the Cloudflare sync Worker (tools/profile-sync/worker.js).

export const SHARED_SETTINGS = Object.freeze([
  "ratings",
  "animeTitles",
  "myList",
  "forYou",
  "videoRowsOnly",
  "billboard",
  "billboardSource",
  "billboardInterval",
  "newEpisodes",
  "airingRow",
  "whoIsWatching",
  "watchedTitles",
  "librarySort",
  "streamRows",
  "streamTools",
  "addonTools",
  "watchStats",
  "reviews",
  "tmdbKey",
  "mdblistKey",
  "tvdbKey",
  "veraOpenRouterKey",
  "veraAiModel",
  "veraAiBillboard",
  "veraAiPosterCheck",
  "quickPlay",
  "quickPlayMemory",
  "quickPlayQuality",
  "quickPlayFallback",
  "skipButtons",
  "autoSkip",
  "veraSkipCredits",
  "upNext",
  "veraUpNextCard",
  "fillerGuide",
  "skipFiller",
  "watchParty",
  "partyFollow",
  "partyActivity",
  "veraStreamHide",
  "veraStreamPrefer",
  "veraAiStreamCheck",
  "veraOriginalAudio",
]);

export const SHARED_SETTINGS_JSON = JSON.stringify(SHARED_SETTINGS);

// Keys that clients three-way merge against `base` (and send `e.b` for since REV 151):
// checked against `dxbi.plugin.js` by `vera/sync-modules.mjs`.
export const SYNC_BASED_LITERAL = "/^(viewers|libraryOwners|kidsAllow|(hidden|veraMoods|statsHidden|progress|cwDismissed|homeLayout|libraryCategories):[\\w-]{1,40})$/";

// Subset of SYNC_BASED keys whose clients since REV 106/117 always recover via `keep()` even without
// a local `base`, so the Worker can reject missing `e.b` via per-key `behind` without dropping edits
// on un-updated REV 106-150 devices. (`kidsAllow`/`hidden:*` enforce via `b: 0` on REV 151+; `progress:*` and
// `cwDismissed:*` never belong here: released apps send them without a base and are still taken.)
export const WORKER_REQUIRE_BASE_LITERAL = "/^(viewers|veraMoods:[\\w-]{1,40})$/";
