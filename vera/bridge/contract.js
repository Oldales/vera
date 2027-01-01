// Single source of truth for the Vera JS <-> Native Engine Bridge contract.
// Shared by vera/bridge/* modules, target bundle builders, and cross-platform contract tests
// covering Android (Bridge.kt, MainActivity.kt, Engine.kt) and iOS (Page.swift, Stremio.swift).

export const BRIDGE_VERSION = 1;

/**
 * Stremio's 5 focus Ctx sync actions (stremio-web src/App/App.js).
 * Hidden WebViews on Android Phone / iOS never receive window focus, so Vera triggers these
 * explicitly on foreground resume via coreHub.resumeSync() / engine op "resumeSync".
 */
export const CORE_RESUME_SYNC_ACTIONS = Object.freeze([
  Object.freeze({ name: "PullAddonsFromAPI", action: Object.freeze({ action: "Ctx", args: Object.freeze({ action: "PullAddonsFromAPI" }) }) }),
  Object.freeze({ name: "PullUserFromAPI", action: Object.freeze({ action: "Ctx", args: Object.freeze({ action: "PullUserFromAPI", args: Object.freeze({}) }) }) }),
  Object.freeze({ name: "SyncLibraryWithAPI", action: Object.freeze({ action: "Ctx", args: Object.freeze({ action: "SyncLibraryWithAPI" }) }) }),
  Object.freeze({ name: "PullNotifications", action: Object.freeze({ action: "Ctx", args: Object.freeze({ action: "PullNotifications" }) }) }),
  Object.freeze({ name: "RemoteConfig", action: Object.freeze({ action: "Ctx", args: Object.freeze({ action: "RemoteConfig", args: Object.freeze({ action: "Pull" }) }) }) }),
]);

/**
 * Core events indicating an account/session transition that requires resetting cached snapshots
 * and waking the plugin's account watcher.
 */
export const VERA_ACCOUNT_EVENTS = Object.freeze([
  "UserLoggedOut",
  "SessionDeleted",
  "UserAuthenticated",
  "ProfilePushedToStorage",
]);
export const VERA_ACCOUNT_EVENT_LIST = VERA_ACCOUNT_EVENTS;

/**
 * Native host bridge methods exposed on window.DxbiTV by Android (Bridge.kt) and iOS (Page.swift).
 * `android` / `ios` record which native hosts implement each method.
 */
export const HOST_METHODS = Object.freeze({
  pluginSource: Object.freeze({ android: true, ios: true }),
  getSettings: Object.freeze({ android: true, ios: true }),
  saveSetting: Object.freeze({ android: true, ios: true }),
  play: Object.freeze({ android: true, ios: true }),
  activePlayback: Object.freeze({ android: true, ios: true }),
  takePendingClose: Object.freeze({ android: true, ios: true }),
  control: Object.freeze({ android: true, ios: true }),
  openExternal: Object.freeze({ android: true, ios: true }),
  toast: Object.freeze({ android: true, ios: true }),
  engine: Object.freeze({ android: true, ios: true }),
  findServers: Object.freeze({ android: true, ios: true }),
  deviceInfo: Object.freeze({ android: true, ios: true }),
  utcOffset: Object.freeze({ android: true, ios: true }),
  isPhone: Object.freeze({ android: true, ios: true }),
  version: Object.freeze({ android: true, ios: true }),
  veraProbeStream: Object.freeze({ android: true, ios: true }),
  veraCheckUpdates: Object.freeze({ android: true, ios: true }),
  // Android-only host capabilities (optional on iOS; host adapter degrades gracefully).
  // The four veraProblem* methods bridge Android's native VeraCrashLog queue; iOS has no native crash queue
  // (live iOS errors log directly to window.veraLog?.add and user reports use report.preview / report.send).
  torrentUrl: Object.freeze({ android: true, ios: false }),
  askTorrent: Object.freeze({ android: true, ios: false }),
  dismissTorrent: Object.freeze({ android: true, ios: false }),
  veraPendingProblems: Object.freeze({ android: true, ios: false }),
  veraProblemQueued: Object.freeze({ android: true, ios: false }),
  veraProblemsQueued: Object.freeze({ android: true, ios: false }),
  veraProblemAccount: Object.freeze({ android: true, ios: false }),
  veraVoiceSearch: Object.freeze({ android: true, ios: false }),
  rankSearch: Object.freeze({ android: true, ios: false }),
  veraOfferOtherApp: Object.freeze({ android: true, ios: false }),
  veraNextEnd: Object.freeze({ android: true, ios: true }),
  veraNextRefused: Object.freeze({ android: true, ios: false }),
  veraResumeFallback: Object.freeze({ android: true, ios: false }),
  veraNetBudget: Object.freeze({ android: true, ios: false }),
  veraFetch: Object.freeze({ android: true, ios: false }),
  veraFetchCancel: Object.freeze({ android: true, ios: false }),
  veraNativeSkips: Object.freeze({ android: true, ios: false }),
  // iOS-only host capabilities (Android pages can reach http:// LAN servers directly)
  serverUp: Object.freeze({ android: false, ios: true }),
});

/**
 * Fields of a close (takePendingClose) that only some hosts send: the page must work without them.
 * veraHeard: the language of the sound that played at the end when it came from another copy, by the name streams go by
 * ("French", "Portuguese (Brazil)"). Left out when it was the video's own, or isn't known.
 * veraNativePlayedMs: how long the player itself played, for a page that slept or restarted meanwhile.
 */
export const CLOSE_OPTIONAL_FIELDS = Object.freeze({
  veraHeard: Object.freeze({ android: true, ios: false }),
  veraNativePlayedMs: Object.freeze({ android: true, ios: true }),
});

/**
 * RPC ops accepted by window.__dxbiEngine.handle({ id, op, args, at }).
 */
export const ENGINE_OPS = Object.freeze([
  "veraSearch",
  "watch",
  "get",
  "load",
  "unload",
  "dispatch",
  "loadRange",
  "library",
  "watched",
  "videoWatched",
  "dismiss",
  "addonInstall",
  "addonUninstall",
  "addonFromUrl",
  "updateSettings",
  "signIn",
  "signOut",
  "play",
  "veraResume",
  "dx",
  "route",
  "veraPing",
  "veraTimings",
  "resumeSync",
  "go",
  "settings",
  "saveSetting",
]);

/**
 * Message types pushed from JS engine to native (Engine.kt / Page.swift).
 */
export const ENGINE_OUTBOUND_TYPES = Object.freeze([
  "reply",
  "state",
  "ready",
  "event",
  "addons",
  "rules",
  "gone",
]);

/**
 * Native -> JS callbacks invoked by MainActivity.kt / Bridge.kt / Page.swift / Stremio.swift.
 */
export const NATIVE_TO_JS_CALLBACKS = Object.freeze({
  tv: Object.freeze([
    "onProgress",
    "playerClosed",
    "onPartyTick",
    "back",
    "cancelNext",
    "playerShown",
    "playbackMoved",
    "restoreCastPlayback",
    "torrentAnswer",
    "onVoiceResult",
    "probeDone",
    "fetchDone",
    "serversFound",
  ]),
  engine: Object.freeze([
    "handle",
    "veraResendSideChannels",
  ]),
  plugin: Object.freeze([
    "partyLeave",
  ]),
});

/**
 * Plugin APIs on window.__dxbi required by the mobile engine and playback bridge.
 */
export const PLUGIN_PHONE_API = Object.freeze([
  "billboard",
  "myList",
  "forYou",
  "airing",
  "layout",
  "viewers",
  "reviews",
  "streams",
  "play",
  "veraVerdict",
  "veraDecide",
  "veraRules",
  "veraRulesSnapshot",
  "veraTitle",
  "veraKeep",
  "veraNextUp",
]);

/**
 * Plugin methods whose return values must pass through the Kids/hidden title filter (veraKeep).
 */
export const VERA_FILTERED_DX_METHODS = Object.freeze([
  "phone.billboard",
  "phone.veraUpgradeBillboard",
  "phone.veraBillboardLater",
  "phone.myList",
  "phone.airing",
  "phone.veraAiringLater",
  "phone.forYou",
  "phone.veraNewForYou",
  "phone.veraMoodRows",
  "phone.veraMoodSeeds",
  "phone.statsV3",
  "phone.statsHistory",
  "phone.statsStory",
  "phone.statsDecadeTitles",
]);

/**
 * The watch diary's methods on window.__dxbi.phone (vera/stats/api.js; shapes in vera/stats/contract.js). The names
 * and the shapes are frozen. The answers are also in VERA_FILTERED_DX_METHODS; the edits
 * answer { ok, reason? }.
 */
export const STATS_DX_METHODS = Object.freeze({
  answers: Object.freeze([
    "phone.statsV3",
    "phone.statsHistory",
    "phone.statsStory",
    "phone.statsDecadeTitles",
  ]),
  edits: Object.freeze([
    "phone.statsDeleteLine",
    "phone.statsSetOpinion",
    "phone.statsHide",
    "phone.statsDeleteAll",
    "phone.statsRemoveImport",
  ]),
});

/**
 * Plugin and engine APIs on window.__dxbi / window.__dxbi.phone / window.__dxbiEngine
 * accessed by vera/bridge/playback.js through vera/bridge/plugin-adapter.js.
 */
export const PLUGIN_PLAYBACK_API = Object.freeze({
  viewer: Object.freeze([
    "veraViewer",
    "veraViewerProfile",
    "veraAdultOn",
    "veraResumeGeneration",
    "veraResumeAccount",
    "phone.viewers",
    "phone.veraCalledOff",
  ]),
  resume: Object.freeze([
    "veraResumePlaying",
    "veraResumeRouteFailed",
    "veraResumeRouteBrief",
  ]),
  streams: Object.freeze([
    "veraStreamChoices",
    "veraTvStreamChoices",
    "veraStreamOrder",
    "veraLighterStreams",
    "veraStreamMirrors",
    "veraStreamTraits",
    "veraStreamRates",
    "veraTraitsOfLabel",
    "veraSoundOfLabel",
    "veraRuntimeOf",
    "veraResolvedUrl",
    "veraStreamMime",
    "veraQualityLink",
    "veraIsCastableStream",
    "veraLinkVerdict",
    "veraLinkHolds",
    "veraRetried",
    "veraPlayed",
    "veraPlayNote",
    "veraTvPlaying",
    "veraQuickPlayNext",
    "quickPlayNext",
    "streamHints",
    "findStream",
    "veraAdultMarkedOf",
    "veraAdultStoredOf",
    "veraAdultTitleOf",
  ]),
  nextUp: Object.freeze([
    "veraUpNext",
    "veraNextTick",
    "veraNextLink",
    "veraNextLinkAsync",
    "veraNextPeek",
    "veraNextPeekAsync",
    "veraNextCommit",
    "phone.veraNextTick",
    "phone.veraNextLink",
    "phone.veraNextLinkAsync",
    "phone.veraNextPeek",
    "phone.veraNextPeekAsync",
    "phone.veraNextCommit",
  ]),
  party: Object.freeze([
    "partyInfo",
    "veraPartyNote",
  ]),
  diagnostics: Object.freeze([
    "note",
    "statsPlayed",
    "diaryStart",
    "diaryProgress",
    "diaryClose",
    "settings",
    "openTrailer",
    "titleColourOf",
    "skipSegments",
    "skipSegmentsCached",
    "veraTvSkipGaps",
    "veraCachedLanguage",
    "veraLookupLanguage",
    "veraTitleCountry",
    "veraTv2Finding",
  ]),
  engine: Object.freeze([
    "veraRepush",
    "veraViewOf",
    "veraVerdict",
    "afterPlaying",
    "veraPickFailed",
    "veraResumeFailed",
  ]),
});
