// GENERATED from vera/bridge/* by `node vera/sync-modules.mjs` — edit vera/bridge/*, not this file.
(function () {
  "use strict";
  /* VERA:MODULE vera/bridge/contract.js */
// Single source of truth for the Vera JS <-> Native Engine Bridge contract.
// Shared by vera/bridge/* modules, target bundle builders, and cross-platform contract tests
// covering Android (Bridge.kt, MainActivity.kt, Engine.kt) and iOS (Page.swift, Stremio.swift).

const BRIDGE_VERSION = 1;

/**
 * Stremio's 5 focus Ctx sync actions (stremio-web src/App/App.js).
 * Hidden WebViews on Android Phone / iOS never receive window focus, so Vera triggers these
 * explicitly on foreground resume via coreHub.resumeSync() / engine op "resumeSync".
 */
const CORE_RESUME_SYNC_ACTIONS = Object.freeze([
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
const VERA_ACCOUNT_EVENTS = Object.freeze([
  "UserLoggedOut",
  "SessionDeleted",
  "UserAuthenticated",
  "ProfilePushedToStorage",
]);
const VERA_ACCOUNT_EVENT_LIST = VERA_ACCOUNT_EVENTS;

/**
 * Native host bridge methods exposed on window.DxbiTV by Android (Bridge.kt) and iOS (Page.swift).
 * `android` / `ios` record which native hosts implement each method.
 */
const HOST_METHODS = Object.freeze({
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
const CLOSE_OPTIONAL_FIELDS = Object.freeze({
  veraHeard: Object.freeze({ android: true, ios: false }),
  veraNativePlayedMs: Object.freeze({ android: true, ios: true }),
});

/**
 * RPC ops accepted by window.__dxbiEngine.handle({ id, op, args, at }).
 */
const ENGINE_OPS = Object.freeze([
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
const ENGINE_OUTBOUND_TYPES = Object.freeze([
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
const NATIVE_TO_JS_CALLBACKS = Object.freeze({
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
const PLUGIN_PHONE_API = Object.freeze([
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
const VERA_FILTERED_DX_METHODS = Object.freeze([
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
const STATS_DX_METHODS = Object.freeze({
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
const PLUGIN_PLAYBACK_API = Object.freeze({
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
  /* VERA:MODULE vera/bridge/host.js */
// Deep Host Adapter for the native WebView bridge (window.DxbiTV on Android Bridge.kt and iOS Page.swift).
// Encapsulates the per-launch security token, capability checks, safe JSON parsing, and a single
// correlated async request channel used by probeStream, veraFetch, veraVoiceSearch, and askTorrent.

/**
 * Correlated async request channel over a fire-and-callback native bridge.
 * Handles sequence IDs, deadlines, AbortSignal cancellation, and safe single-settlement.
 */
function createPendingChannel({
  prefix = "r",
  defaultTimeoutMs = 10000,
  minTimeoutMs = 500,
  maxTimeoutMs = 60000,
  timeoutGraceMs = 0,
  timeoutValue = null,
  singleFlight = false,
  busyValue = null,
  setTimeout: setT = globalThis.setTimeout,
  clearTimeout: clearT = globalThis.clearTimeout,
} = {}) {
  const pending = new Map();
  let seq = 0;

  function clampTimeout(ms) {
    const raw = Number(ms);
    const base = Number.isFinite(raw) && raw > 0 ? raw : defaultTimeoutMs;
    return Math.max(minTimeoutMs, Math.min(base, maxTimeoutMs));
  }

  function settle(id, value) {
    const key = String(id);
    const entry = pending.get(key);
    if (!entry) return false;
    pending.delete(key);
    if (entry.timer && typeof clearT === "function") clearT(entry.timer);
    if (entry.offAbort) entry.offAbort();
    entry.resolve(value);
    return true;
  }

  function start(dispatchFn, { timeoutMs, signal, onCancel, errorValue = null, owner = null } = {}) {
    if (singleFlight && pending.size > 0) return Promise.resolve(busyValue);
    const abortSignal = signal && typeof signal.addEventListener === "function" ? signal : null;
    if (abortSignal && abortSignal.aborted) return Promise.resolve(null);

    const id = prefix + (++seq);
    const ms = clampTimeout(timeoutMs);

    return new Promise((resolve) => {
      const entry = { id, owner, resolve, timer: null, offAbort: null };
      if (typeof setT === "function") {
        entry.timer = setT(() => {
          settle(id, typeof timeoutValue === "function" ? timeoutValue() : timeoutValue);
        }, ms + timeoutGraceMs);
      }
      if (abortSignal) {
        const onAbort = () => {
          if (pending.get(id) !== entry) return;
          try { onCancel?.(id); } catch (_) { /* native side may already have finished */ }
          settle(id, null);
        };
        abortSignal.addEventListener("abort", onAbort, { once: true });
        entry.offAbort = () => {
          try { abortSignal.removeEventListener("abort", onAbort); } catch (_) { /* gone */ }
        };
      }
      pending.set(id, entry);
      try {
        dispatchFn(id, ms);
      } catch (_) {
        settle(id, typeof errorValue === "function" ? errorValue() : errorValue);
      }
    });
  }

  function cancelByOwner(owner, value, notify) {
    for (const [id, entry] of [...pending.entries()]) {
      if (entry.owner === owner) {
        settle(id, value);
        try { notify?.(id); } catch (_) { /* ignore */ }
      }
    }
  }

  function clear(value = null) {
    for (const id of [...pending.keys()]) settle(id, value);
  }

  return {
    start,
    settle,
    cancelByOwner,
    clear,
    size: () => pending.size,
  };
}

/**
 * Wraps window.DxbiTV behind a clean, token-encapsulated adapter.
 * Every bridge.<method>(...) call stays explicit so static contract checks remain exact.
 */
function createHostAdapter(bridge, token, {
  setTimeout: setT = globalThis.setTimeout,
  clearTimeout: clearT = globalThis.clearTimeout,
  randomId = () => Math.random().toString(36).slice(2, 8),
} = {}) {
  if (!bridge) return null;

  const isPhone = (() => {
    try { return !!bridge.isPhone(); } catch (_) { return false; }
  })();

  const voiceSession = randomId();
  const voiceChannel = createPendingChannel({
    prefix: "v-" + voiceSession + "-",
    defaultTimeoutMs: 45000,
    minTimeoutMs: 1000,
    maxTimeoutMs: 60000,
    timeoutValue: () => ({ text: "", error: "timeout" }),
    singleFlight: true,
    busyValue: { text: "", error: "busy" },
    setTimeout: setT,
    clearTimeout: clearT,
  });

  const probeChannel = createPendingChannel({
    prefix: "a",
    defaultTimeoutMs: 5500,
    minTimeoutMs: 500,
    maxTimeoutMs: 15000,
    timeoutGraceMs: 500,
    timeoutValue: () => ({ reason: "", resolvedUrl: null, status: 0, queued: true }),
    setTimeout: setT,
    clearTimeout: clearT,
  });

  const fetchChannel = createPendingChannel({
    prefix: "f",
    defaultTimeoutMs: 20000,
    minTimeoutMs: 1000,
    maxTimeoutMs: 60000,
    timeoutGraceMs: 1500,
    timeoutValue: () => ({ status: 0, body: "" }),
    setTimeout: setT,
    clearTimeout: clearT,
  });

  let torrentPrompt = null;
  let torrentPromptId = 0;

  function torrentAnswer(id, choice) {
    if (torrentPrompt?.id !== id) return;
    const prompt = torrentPrompt;
    torrentPrompt = null;
    prompt.resolve(choice);
  }

  function dismissTorrentPrompt(owner) {
    if (torrentPrompt?.owner === owner) {
      const { id } = torrentPrompt;
      torrentAnswer(id, 2);
      bridge.dismissTorrent?.(token, id);
    }
  }

  const capabilities = Object.freeze({
    phone: isPhone,
    torrentEngine: !!bridge.torrentUrl,
    torrentDownloads: isPhone && !!bridge.torrentUrl,
    askTorrent: !!bridge.askTorrent,
    voiceSearch: !!bridge.veraVoiceSearch,
    rankSearch: !!bridge.rankSearch,
    probeStream: !!bridge.veraProbeStream,
    nativeFetch: !!bridge.veraFetch,
    resumeFallback: !!bridge.veraResumeFallback,
    nativeSkips: !!bridge.veraNativeSkips,
    serverUp: !!bridge.serverUp,
    engine: !!bridge.engine,
  });

  const native = {
    pluginSource: () => bridge.pluginSource(token),
    getSettings: (plugin) => bridge.getSettings(token, plugin),
    saveSetting: (plugin, key, valueJson) => bridge.saveSetting(token, plugin, key, valueJson),
    play: (json) => bridge.play(token, json),
    activePlayback: () => bridge.activePlayback(token),
    takePendingClose: () => bridge.takePendingClose(token),
    openExternal: (url) => bridge.openExternal(token, url),
    control: (command) => bridge.control(token, JSON.stringify(command)),
    findServers: () => bridge.findServers(token),
    torrentUrl: (json) => (bridge.torrentUrl ? bridge.torrentUrl(token, json) : ""),
    toast: (text) => { if (bridge.toast) bridge.toast(token, String(text)); },
    engine: (message) => {
      if (!bridge.engine) return false;
      bridge.engine(token, typeof message === "string" ? message : JSON.stringify(message));
      return true;
    },
    askTorrent: (owner) => {
      if (!bridge.askTorrent) return Promise.resolve(null);
      torrentPrompt?.resolve(2);
      return new Promise((resolve) => {
        torrentPrompt = { id: ++torrentPromptId, owner, resolve };
        bridge.askTorrent(token, torrentPrompt.id);
      });
    },
    deviceInfo: () => {
      try { return JSON.parse(bridge.deviceInfo ? bridge.deviceInfo(token) : "{}"); }
      catch (_) { return {}; }
    },
    // (REV 143: a failing bridge says so, { error }, for veraPick.adaptiveCap's log)
    veraNetBudget: () => { try { return JSON.parse(bridge.veraNetBudget ? bridge.veraNetBudget(token) : "{}"); } catch (e) { return { error: (e && e.name) || "Error" }; } },
    veraCheckUpdates: () => { if (bridge.veraCheckUpdates) bridge.veraCheckUpdates(token); },
    veraVoiceSearch: (reqId, prompt) => {
      if (bridge.veraVoiceSearch) bridge.veraVoiceSearch(token, String(reqId || ""), String(prompt || ""));
    },
    rankSearch: (query, rowsJson) => (
      bridge.rankSearch
        ? bridge.rankSearch(token, String(query || ""), typeof rowsJson === "string" ? rowsJson : JSON.stringify(rowsJson || []))
        : ""
    ),
    veraOfferOtherApp: (json, reason) => { if (bridge.veraOfferOtherApp) bridge.veraOfferOtherApp(token, json, reason); },
    veraNextEnd: (nextToken) => { if (bridge.veraNextEnd) bridge.veraNextEnd(token, Number(nextToken) || 0); },
    veraNextRefused: (nextToken, verdict) => {
      if (!bridge.veraNextRefused) return false;
      bridge.veraNextRefused(token, Number(nextToken) || 0, verdict);
      return true;
    },
    veraResumeFallback: bridge.veraResumeFallback
      ? (nextToken, info) => bridge.veraResumeFallback(token, nextToken, info.type, info.id, info.videoId ?? null, info.viewer ?? null, !!info.transient)
      : null,
    utcOffset: () => {
      try { return bridge.utcOffset ? bridge.utcOffset(token) : null; }
      catch (_) { return null; }
    },
    veraPendingProblems: (account) => bridge.veraPendingProblems?.(token, account) || "",
    veraProblemsQueued: (account, ids) => {
      if (!Array.isArray(ids) || !ids.length) return;
      if (bridge.veraProblemsQueued) bridge.veraProblemsQueued(token, account, JSON.stringify(ids));
      else if (bridge.veraProblemQueued) {
        for (const id of ids) bridge.veraProblemQueued(token, account, id);
      }
    },
    veraProblemAccount: (account) => { bridge.veraProblemAccount?.(token, account); },
    veraNativeSkips: () => {
      try { return !!(bridge.veraNativeSkips && bridge.veraNativeSkips()); }
      catch (_) { return false; }
    },
    serverUp: bridge.serverUp ? (url) => bridge.serverUp(token, url) : null,
  };

  const voiceSearch = bridge.veraVoiceSearch
    ? (prompt) => voiceChannel.start(
        (id) => native.veraVoiceSearch(id, prompt),
        { errorValue: () => ({ text: "", error: "unavailable" }) },
      )
    : null;

  const probeStream = bridge.veraProbeStream
    ? (url, headers, timeoutMs) => probeChannel.start(
        (id, ms) => bridge.veraProbeStream(token, id, String(url || ""), JSON.stringify(headers || {}), ms),
        { timeoutMs, errorValue: null },
      )
    : null;

  const nativeFetch = bridge.veraFetch
    ? (url, init, timeoutMs) => {
        const o = init || {};
        return fetchChannel.start(
          (id, ms) => bridge.veraFetch(
            token,
            id,
            String(o.method || "GET"),
            String(url || ""),
            JSON.stringify(o.headers || {}),
            o.body == null ? null : String(o.body),
            ms,
          ),
          {
            timeoutMs,
            signal: o.signal,
            onCancel: (id) => { bridge.veraFetchCancel?.(token, id); },
            errorValue: null,
          },
        );
      }
    : null;

  const rankSearch = bridge.rankSearch
    ? (query, rowsOrPayload) => {
        try {
          const raw = native.rankSearch(query, rowsOrPayload);
          return raw ? JSON.parse(raw) : null;
        } catch (_) {
          return null;
        }
      }
    : null;

  const callbacks = {
    torrentAnswer,
    dismissTorrentPrompt,
    onVoiceResult(reqId, text, error) {
      voiceChannel.settle(String(reqId || ""), { text: String(text || ""), error: String(error || "") });
    },
    probeDone(id, raw) {
      let res = raw;
      if (typeof raw === "string") {
        try { res = JSON.parse(raw); } catch (_) { res = null; }
      }
      probeChannel.settle(String(id), res && typeof res === "object" ? res : { reason: "", resolvedUrl: null, status: 0 });
    },
    fetchDone(id, raw) {
      let res = null;
      try { res = JSON.parse(raw); } catch (_) { res = null; }
      const ok = res && typeof res === "object" && typeof res.status === "number" && res.status >= 0;
      fetchChannel.settle(String(id), ok ? { status: res.status, body: String(res.body || "") } : null);
    },
  };

  return {
    capabilities,
    native,
    voiceSearch,
    probeStream,
    nativeFetch,
    rankSearch,
    callbacks,
    // Expose low-level bridge only for rare legacy feature checks
    raw: bridge,
  };
}
  /* VERA:MODULE vera/bridge/page-history.js */
// Keeps Stremio's own router on the page Vera opened (PageHistorySpec.lean).

// A page Stremio opens with a view transition is drawn by the transition's callback, some frames later. One for a page
// the browser has left by then would put that page back over the newer one: an episode's page over the player, which
// closed the player in Stremio's core and lost the place in the episode.
function keepNewestPage(document, location) {
  const native = document?.startViewTransition;
  if (typeof native !== "function" || !location) return;
  document.startViewTransition = function (update, ...rest) {
    if (typeof update !== "function") return native.call(document, update, ...rest);
    const href = location.href;
    return native.call(document, () => (location.href === href ? update() : undefined), ...rest);
  };
}

const EPISODE_PAGE = /^#\/(?:detail|metadetails)\/[^/?]+\/[^/?]+\/[^/?]+/;

// An episode's page opened by its address: Stremio's router slips the show's page in under it, unless its entry says
// `fromVideos`. That can happen after the player opened (over it), and Back then stops at the same title page again.
function episodeState(hash, state) {
  if (!EPISODE_PAGE.test(String(hash || "")) || state?.usr?.fromVideos === true) return state;
  return { ...(state || { idx: null }), usr: { ...state?.usr, fromVideos: true } };
}

// Every app but Windows (Vera draws the pages itself there, so the show's page is never wanted under an episode's). Runs
// before Stremio's scripts: its router reads the state in its own popstate listener, after this one.
function markEpisodePages(window) {
  const { history, location } = window;
  if (!history || !location) return;
  const hashOf = (url) => {
    const at = url == null || url === "" ? location.hash : String(url);
    return at.includes("#") ? at.slice(at.indexOf("#")) : "";
  };
  const replace = history.replaceState;
  for (const method of ["pushState", "replaceState"]) {
    const original = history[method];
    if (typeof original !== "function") continue;
    history[method] = function (state, title, url) {
      const marked = episodeState(hashOf(url), state);
      return url === undefined ? original.call(this, marked, title) : original.call(this, marked, title, url);
    };
  }
  const mark = () => {
    const state = episodeState(location.hash, history.state);
    if (state !== history.state && typeof replace === "function") replace.call(history, state, "");
  };
  window.addEventListener("popstate", mark, true);
  mark();
}
  /* VERA:MODULE vera/bridge/core-hub.js */
// Deep Core Event Hub & Readiness Seam for Stremio's WASM Core (window.core / window.onCoreEvent).
// Shared by dxbi-tv.js, dxbi-engine.js, and future headless /engine.html (Track B Phase 2/3).
//
// Invariants preserved:
// - P1-2: prefer live (patched) window.core while keeping the last working getState/dispatch refs
// - P1-3: DOCUMENT_START window.onCoreEvent multicast hub that preserves Stremio's own handler,
//         exposes window.__veraOnCoreEvent(fn) => unsubscribe, and fans out CoreEvent to window.__veraCoreEvents
// - W-1: listens for __veraCoreReady hook AND falls back to polling for window.core.getState
// - Phase 3 seam: rate-limited, auth- and profile-settled-guarded resumeSync() dispatching the 5 Stremio focus Ctx actions

const DEFAULT_RESUME_INTERVAL_MS = 30000;
const RECONNECT_FLAP_MS = 10000;
const ACCOUNT_RESET_EVENTS = new Set(["UserLoggedOut", "SessionDeleted", "UserAuthenticated"]);

function createCoreHub(window = globalThis, {
  pollMs = 100,
  setTimeout = globalThis.setTimeout,
  clearTimeout = globalThis.clearTimeout,
  now = () => Date.now(),
  console: log = globalThis.console,
} = {}) {
  // Stremio Web v6 exposes Core on window.core: prefer live (patched) window.core and keep the last working reference (P1-2)
  const permanent = (window.__permanentCore = window.__permanentCore || { getState: null, dispatch: null });
  const rememberCore = (value) => {
    if (typeof value?.getState === "function") permanent.getState = (...args) => value.getState(...args);
    if (typeof value?.dispatch === "function") permanent.dispatch = (...args) => value.dispatch(...args);
  };
  rememberCore(window.core);

  function core() {
    rememberCore(window.core);
    return { ...permanent };
  }

  function liveCore() {
    rememberCore(window.core);
    return window.core || null;
  }

  // Shared DOCUMENT_START window.onCoreEvent hub (P1-3): runs before concatenated dxbi-engine.js,
  // preserves pageHandler, exposes window.__veraOnCoreEvent(fn) => unsubscribe, and fans out CoreEvent
  // to window.__veraCoreEvents.
  if (typeof window.__veraOnCoreEvent !== "function") {
    const coreEventListeners = new Set();
    const existingCoreEventHandler = window.onCoreEvent;
    let pageCoreEventHandler = typeof existingCoreEventHandler === "function" ? existingCoreEventHandler : null;
    const coreEventHub = (event) => {
      if (event && event.name === "CoreEvent" && event.args &&
          event.args.event === "StorageRecovered" && Array.isArray(event.args.args?.keys) && event.args.args.keys.length) {
        window.__veraStorageRecovered = event.args.args.keys.filter((k) => typeof k === "string");
      }
      if (pageCoreEventHandler) {
        try { pageCoreEventHandler.call(window, event); } catch (err) { log?.warn?.("[Vera] page core event handler", err); }
      }
      for (const fn of [...coreEventListeners]) {
        try { fn(event); } catch (err) { log?.warn?.("[Vera] core event listener", err); }
      }
      if (event && event.name === "CoreEvent" && event.args) {
        const unwrapped = { event: event.args.event, args: event.args.args || null };
        for (const listener of [...(window.__veraCoreEvents || [])]) {
          try { listener(unwrapped); } catch (err) { log?.warn?.("[Vera] core event listener", err); }
        }
      }
    };
    window.__veraOnCoreEvent = (fn) => {
      if (typeof fn !== "function") return () => {};
      coreEventListeners.add(fn);
      return () => { coreEventListeners.delete(fn); };
    };
    try {
      Object.defineProperty(window, "onCoreEvent", {
        configurable: true,
        get() { return coreEventHub; },
        set(handler) { if (handler !== coreEventHub) pageCoreEventHandler = typeof handler === "function" ? handler : null; },
      });
    } catch (err) {
      log?.warn?.("[dx.bi TV] can't install core event hub", err);
    }
  }

  // W-1 + fallback readiness promise: resolves as soon as window.core.getState is available
  let readyResolved = false;
  let resolveReady;
  const coreReady = new Promise((resolve) => {
    resolveReady = () => {
      if (readyResolved) return;
      readyResolved = true;
      rememberCore(window.core);
      resolve();
    };
  });

  if (window.core && typeof window.core.getState === "function") {
    resolveReady();
  } else {
    const prevReadyHook = typeof window.__veraCoreReady === "function" ? window.__veraCoreReady : null;
    window.__veraCoreReady = (...args) => {
      if (prevReadyHook) {
        try { prevReadyHook(...args); } catch (_) { /* ignore */ }
      }
      if (window.core && typeof window.core.getState === "function") resolveReady();
    };
    const look = () => {
      if (readyResolved) return;
      if (window.core && typeof window.core.getState === "function") {
        resolveReady();
        return;
      }
      if (typeof setTimeout === "function") setTimeout(look, pollMs);
    };
    look();
  }

  const lastSyncByProfile = new Map();
  let lastSyncAt = 0;
  let lastAccountId = "";
  let resetEpoch = 0;
  let resumeInFlight = null;
  let pendingForced = false;
  let pendingForcedPromise = null;
  let onlineTimer = null;

  function resetResumeSync() {
    resetEpoch += 1;
    lastSyncByProfile.clear();
    lastSyncAt = 0;
    lastAccountId = "";
    pendingForced = false;
    pendingForcedPromise = null;
    if (onlineTimer != null) {
      try { if (typeof clearTimeout === "function") clearTimeout(onlineTimer); } catch (_) { /* ignore */ }
      onlineTimer = null;
    }
  }

  if (typeof window.__veraOnCoreEvent === "function") {
    window.__veraOnCoreEvent((event) => {
      if (event && event.name === "CoreEvent" && ACCOUNT_RESET_EVENTS.has(event.args?.event)) {
        resetResumeSync();
      }
    });
  }

  function isOnline() {
    return typeof window.navigator === "undefined" || window.navigator?.onLine !== false;
  }

  function selectedProfileOf(ctx) {
    return (Array.isArray(ctx?.userProfiles) ? ctx.userProfiles : []).find((p) => p?.selected) || null;
  }

  // (REV 53: Vera's viewer and Stremio's selected profile must agree before dispatching focus syncs.)
  function isProfileSettled(ctx) {
    const want = window.__dxbi?.veraViewerProfile?.() || "";
    if (!want) return true;
    const selected = selectedProfileOf(ctx);
    return !selected || selected._id === want;
  }

  function profileIdentityOf(ctx) {
    const accountId = String(ctx?.profile?.auth?.user?._id || "");
    const viewerId = String(window.__dxbi?.veraViewer?.() || "anon");
    const selected = selectedProfileOf(ctx);
    const stremioId = String(window.__dxbi?.veraViewerProfile?.() || selected?._id || "");
    return { accountId, viewerId, stremioId, key: `${accountId}:${viewerId}:${stremioId}` };
  }

  /**
   * Single foreground/reconnect sync implementation dispatching Stremio's 5 focus Ctx actions.
   * Mirrors `vera/proofs/ResumeSyncSpec.lean`:
   * - Repushes Continue Watching before the 30 s per-profile throttle so local progress appears promptly.
   * - Enforces signed-out, unsettled-profile, and in-flight guards; resets cooldowns on account change/sign-out.
   * - Skips PullNotifications while offline; opportunistically reloads an Err streaming server on non-iOS only.
   */
  async function resumeSync({ minIntervalMs = DEFAULT_RESUME_INTERVAL_MS, force = false, wait = false, isSettled = null } = {}) {
    // (REV 67: Home's Continue Watching read again from Stremio's core each time, even when rate-limited)
    try { window.__dxbiEngine?.veraRepush?.(["continue_watching_preview"]); } catch (_) { /* the sync below still runs */ }
    if (!wait) {
      const c = liveCore();
      if (!c || typeof c.getState !== "function" || typeof c.dispatch !== "function") {
        return { ok: false, skipped: "not-ready", dispatched: [], failed: [] };
      }
    }
    if (resumeInFlight) {
      if (!force) return resumeInFlight;
      // Forced reconnect arriving during an in-flight run queues a follow-up instead of joining a non-forced run;
      // attach to both fulfillment and rejection so a thrown in-flight run never wedges the queue.
      if (!pendingForcedPromise) {
        const queuedEpoch = resetEpoch;
        pendingForced = true;
        let queuedPromise = null;
        const followUp = () => {
          if (pendingForcedPromise === queuedPromise) pendingForcedPromise = null;
          if (!pendingForced || queuedEpoch !== resetEpoch) {
            return { ok: false, skipped: "signed-out", dispatched: [], failed: [] };
          }
          pendingForced = false;
          if (!isOnline()) return { ok: false, skipped: "offline", dispatched: [], failed: [] };
          return resumeSync({ minIntervalMs, force: true, wait, isSettled });
        };
        queuedPromise = resumeInFlight.then(followUp, followUp);
        pendingForcedPromise = queuedPromise;
      }
      return pendingForcedPromise;
    }
    const runEpoch = resetEpoch;
    const run = (async () => {
      if (wait) await coreReady;
      if (runEpoch !== resetEpoch) {
        return { ok: false, skipped: "signed-out", dispatched: [], failed: [] };
      }
      const c = liveCore();
      if (!c || typeof c.getState !== "function" || typeof c.dispatch !== "function") {
        return { ok: false, skipped: "not-ready", dispatched: [], failed: [] };
      }
      if (typeof isSettled === "function") {
        const settled = await Promise.resolve().then(() => isSettled()).catch(() => false);
        if (!settled) return { ok: false, skipped: "unsettled", dispatched: [], failed: [] };
      }
      let ctx;
      try {
        ctx = await c.getState("ctx");
      } catch (err) {
        return { ok: false, skipped: "ctx-error", error: String(err?.message || err), dispatched: [], failed: [] };
      }
      if (runEpoch !== resetEpoch) {
        return { ok: false, skipped: "signed-out", dispatched: [], failed: [] };
      }
      if (!ctx?.profile?.auth?.user) {
        resetResumeSync();
        return { ok: false, skipped: "signed-out", dispatched: [], failed: [] };
      }
      if (!isProfileSettled(ctx)) {
        return { ok: false, skipped: "unsettled", dispatched: [], failed: [] };
      }
      const { accountId, stremioId, key } = profileIdentityOf(ctx);
      if (lastAccountId && accountId !== lastAccountId) {
        resetResumeSync();
      }
      const ts = now();
      const lastAt = lastSyncByProfile.get(key) || 0;
      if (!force && lastAt > 0 && ts - lastAt < minIntervalMs) {
        return { ok: false, skipped: "rate-limited", dispatched: [], failed: [] };
      }
      lastSyncByProfile.set(key, ts);
      lastSyncAt = ts;
      lastAccountId = accountId;
      const online = isOnline();
      const dispatched = [];
      const failed = [];
      for (const entry of CORE_RESUME_SYNC_ACTIONS) {
        if (!online && entry.name === "PullNotifications") continue;
        try {
          await c.dispatch(entry.action);
          dispatched.push(entry.name);
        } catch (err) {
          failed.push({ name: entry.name, error: String(err?.message || err) });
        }
      }
      if (dispatched.includes("SyncLibraryWithAPI")) {
        try { window.__dxbi?.veraNoteLibrarySync?.(stremioId, ts); } catch (_) { /* best-effort */ }
      }
      // (P6-4c: opportunistically reload an Err streaming server on non-iOS devices when freshening;
      // fire-and-forget so it does not hold resumeInFlight open)
      if (!window.__dxbiIos) {
        try {
          Promise.resolve(c.getState("streaming_server")).then((ss) => {
            if (ss && ss.settings && ss.settings.type === "Err") {
              try { Promise.resolve(c.dispatch({ action: "StreamingServer", args: { action: "Reload" } })).catch(() => {}); } catch (_) { /* best-effort */ }
            }
          }).catch(() => {});
        } catch (_) { /* best-effort */ }
      }
      return { ok: failed.length === 0, skipped: null, dispatched, failed };
    })();
    const tracked = run.finally(() => {
      if (resumeInFlight === tracked) resumeInFlight = null;
    });
    resumeInFlight = tracked;
    return tracked;
  }

  // (REV 67: back online on phone or TV, re-sync with a 10 s flap guard and bypass the 30 s per-profile cooldown
  // so a reconnect 10-29 s after an offline freshen is never silently skipped. Browser "online" events stay
  // bounded by the 10 s flap window plus signed-out/unsettled guards; safeResumeSync itself strips all caller options.)
  if (!window.__veraOnlineResumeSync && typeof window.addEventListener === "function") {
    window.__veraOnlineResumeSync = true;
    const onOnline = () => {
      if (onlineTimer != null) return;
      const go = () => {
        onlineTimer = null;
        if (!isOnline()) return;
        const left = lastSyncAt > 0 ? RECONNECT_FLAP_MS - (now() - lastSyncAt) : 0;
        if (left > 0) {
          if (typeof setTimeout === "function") onlineTimer = setTimeout(go, left);
          return;
        }
        void resumeSync({ force: true }).catch((err) => log?.warn?.("[Vera] reconnect sync", err));
      };
      const wait = lastSyncAt > 0 ? RECONNECT_FLAP_MS - (now() - lastSyncAt) : 0;
      if (wait <= 0) go();
      else if (typeof setTimeout === "function") onlineTimer = setTimeout(go, wait);
    };
    window.addEventListener("online", onOnline);
  }

  // Public page-safe wrapper: ignores any caller-supplied options (cannot bypass rate limit or settled guard).
  const safeResumeSync = () => resumeSync();

  return {
    core,
    liveCore,
    coreReady,
    isReady: () => readyResolved,
    onCoreEvent: (fn) => window.__veraOnCoreEvent(fn),
    resumeSync,
    safeResumeSync,
    resetResumeSync,
    permanent,
  };
}
  /* VERA:MODULE vera/bridge/plugin-loader.js */
// Stremio Enhanced API shim and built-in Vera plugin loader for Android TV, Android Phone, and iOS.
// Shared across mobile and TV targets; TV-only alert/prompt dialogs are injected at the seam.

const PLUGIN_FILENAME = "dxbi.plugin.js";
const PLUGIN_KEY = PLUGIN_FILENAME.replace(/\.plugin\.js$/, "");

// Options for desktop's in-page player, which Android TV / Phone / iOS don't use (they have native players).
const DESKTOP_ONLY_SETTINGS = new Set([
  "playerExtras",
  "enhance",
  "seekPreviews",
  "subtitleStyle",
  "subtitleFont",
  "subtitleCustomFont",
  "convertVideo",
  "hdrSubtitles",
  "pictureSound",
  "streamStats",
  "preloadNext",
  "skipFiller",
  "rememberPlayback",
  "playerKeys",
  "pip",
  "externalPlayer",
  "remainingTime",
]);

/** Words written for a computer or TV, adapted for phone or TV display. */
function forDeviceText(text, isPhone) {
  if (typeof text !== "string") return text;
  const own = isPhone ? "this phone" : "this TV";
  let out = text.replace(/\bthis PC\b/g, own).replace(/\bthis computer\b/g, own);
  if (!isPhone) return out;
  return out
    .replace(/ On a TV, only[^.]*\./, "")
    .replace(/\bthis TV's\b/g, "this phone's")
    .replace(/\bthis TV\b/g, "this phone")
    .replace(/\b(?:Vera|dx\.bi) TV\b/g, "Vera")
    .replace(/\bdx\.bi\b(?!'s developer)/g, "Vera")
    .replace(/under your profile menu → /g, "in Profile → ")
    .replace(/in your profile menu\b/g, "in Profile");
}

function createPluginHost({
  native,
  voiceSearch = null,
  showAlert = () => Promise.resolve(-1),
  showPrompt = () => Promise.resolve(null),
  isPhone = false,
  win: window = globalThis,
  doc: document = globalThis.document,
} = {}) {
  const schemas = {};
  const savedListeners = {};

  function readSettings(plugin) {
    try {
      return JSON.parse(native.getSettings(plugin) || "{}") || {};
    } catch (_) {
      return {};
    }
  }

  const api = {
    info: (plugin, message) => console.log(`[${plugin}]`, message),
    warn: (plugin, message) => console.warn(`[${plugin}]`, message),
    error: (plugin, message) => console.error(`[${plugin}]`, message),
    getSetting: async (plugin, key) => {
      const value = readSettings(plugin)[key];
      return value === undefined ? null : value;
    },
    getSettings: async (plugin) => readSettings(plugin),
    saveSetting: async (plugin, key, value) => {
      native.saveSetting(plugin, key, JSON.stringify(value === undefined ? null : value));
      const listeners = savedListeners[plugin];
      if (listeners && listeners.length) {
        const all = readSettings(plugin);
        for (const callback of listeners) {
          try { callback(all); } catch (err) { console.error(err); }
        }
      }
      return true;
    },
    // a promise, like Stremio Enhanced's (dx.bi chains on it: without one it stopped before loading
    // the TV's saved settings, so changes in Vera settings never took effect)
    registerSettings: async (plugin, schema) => { schemas[plugin] = schema; },
    onSettingsSaved: (plugin, callback) => { (savedListeners[plugin] = savedListeners[plugin] || []).push(callback); },
    showAlert,
    showPrompt,
    // dx.bi's "Open in mpv / VLC" goes to the app's own player here
    launchExternalPlayer: async (player, url) => {
      native.play(JSON.stringify({ url, title: document.title || "Vera", hash: window.location.hash }));
      return { success: true };
    },
    getExternalPlayerPaths: async () => ({ vlc: null, mpv: null }),
    applyTheme: () => {},
    getGpuRenderer: async () => "auto",
    veraCheckUpdates: () => native.veraCheckUpdates(),
    veraVoiceSearch: voiceSearch || null,
    setGpuRenderer: async () => {},
  };

  window.StremioEnhancedAPI = api;

  function listPhoneSettings() {
    const values = readSettings(PLUGIN_KEY);
    return (schemas[PLUGIN_KEY] || [])
      .filter((o) => !DESKTOP_ONLY_SETTINGS.has(o.key) && o.key !== "focusColour")
      .map((o) => ({
        key: o.key,
        type: o.type,
        label: forDeviceText(o.label, isPhone),
        description: forDeviceText(o.description || "", isPhone),
        sharedBy: window.__dxbi?.keySharedBy(o.key) || "",
        group: o.group || "",
        options: (o.options || []).map((x) => ({ value: x.value, label: x.label })),
        value: values[o.key] === undefined ? o.defaultValue : values[o.key],
      }));
  }

  function savePhoneSetting(key, value) {
    return api.saveSetting(PLUGIN_KEY, key, value);
  }

  function loadInlinePlugin() {
    const PLUGIN = PLUGIN_FILENAME;
    if (!document || document.getElementById(PLUGIN)) return;
    const source = native.pluginSource();
    if (!source) return;
    const script = document.createElement("script");
    script.id = PLUGIN;
    // (REV 189: everything before the plugin on its first line, so an error's stack line is the plugin's own line)
    const key = JSON.stringify(PLUGIN_KEY);
    script.textContent = `(function () { if (window.__veraPluginLoaded) return; window.__veraPluginLoaded = true; ` +
      `const StremioEnhancedAPI = { ` +
      `logger: { info: (m) => window.StremioEnhancedAPI.info(${key}, m), warn: (m) => window.StremioEnhancedAPI.warn(${key}, m), ` +
      `error: (m) => window.StremioEnhancedAPI.error(${key}, m) }, ` +
      `getSetting: (key) => window.StremioEnhancedAPI.getSetting(${key}, key), ` +
      `getSettings: () => window.StremioEnhancedAPI.getSettings(${key}), ` +
      `saveSetting: (key, value) => window.StremioEnhancedAPI.saveSetting(${key}, key, value), ` +
      `registerSettings: (schema) => window.StremioEnhancedAPI.registerSettings(${key}, schema), ` +
      `onSettingsSaved: (cb) => window.StremioEnhancedAPI.onSettingsSaved(${key}, cb), ` +
      `showAlert: window.StremioEnhancedAPI.showAlert, ` +
      `showPrompt: (t, m, d) => window.StremioEnhancedAPI.showPrompt(${key}, t, m, d) }; ` +
      `try { ${source}
      } catch (err) {
        console.error("[dx.bi TV] plugin crashed", err);
      }
    })();
//# sourceURL=${PLUGIN}`;
    (document.body || document.head || document.documentElement).append(script);
  }

  function loadPlugin(onReady) {
    const finish = () => {
      if (typeof onReady === "function") {
        const cb = onReady;
        onReady = null;
        cb();
      }
    };
    const PLUGIN = PLUGIN_FILENAME;
    if (!document || document.getElementById(PLUGIN)) { finish(); return; }
    const scriptUrl = typeof window.__veraPluginUrl === "string" && window.__veraPluginUrl ? window.__veraPluginUrl : "";
    if (scriptUrl) {
      let settled = false;
      let timer = null;
      const script = document.createElement("script");
      script.id = PLUGIN;
      script.src = scriptUrl;
      const fallback = () => {
        if (settled) return;
        settled = true;
        if (timer !== null && typeof clearTimeout === "function") clearTimeout(timer);
        try { script.remove(); } catch (_) { /* ignore */ }
        if (!window.__veraPluginLoaded) loadInlinePlugin();
        finish();
      };
      script.onload = () => {
        if (settled) return;
        if (!window.__veraPluginLoaded) { fallback(); return; }
        settled = true;
        if (timer !== null && typeof clearTimeout === "function") clearTimeout(timer);
        finish();
      };
      script.onerror = fallback;
      if (typeof setTimeout === "function") timer = setTimeout(fallback, 3000);
      (document.head || document.body || document.documentElement).append(script);
      return;
    }
    loadInlinePlugin();
    finish();
  }

  return {
    api,
    schemas,
    readSettings,
    listPhoneSettings,
    savePhoneSetting,
    loadPlugin,
  };
}
  /* VERA:MODULE vera/stats/finished.js */
// Whether a video was watched to its end: one rule for the page's playback (vera/bridge/playback-session.js) and the watch
// diary (recorder.js, plays.js).

const VERA_CREDITS_SLACK_MS = 10000;

// Vera (REV 140): finished, as a close counts it (marked watched, Continue Watching moves on): played to the end; at
// 90% or more (Stremio's own line: past it, its core starts the episode over next time, so it must be marked too); or
// closed in the credits, or in the 10 s before them (left as they start: the credit times are a few seconds off, and
// the page's and the player's can differ, so either counts). A credits time counts only past 60% and 5 s or
// more before the end (REV 131: an end-of-file marker or one near the start would mark a barely started episode watched, and the
// first one's in a file of two episodes is at half);
// the slack is at most 2% of the video and the close itself past half way, so a short clip isn't watched at its start.
function veraFinished(timeMs, durationMs, ended, error, creditsAt) {
  if (error) return false;
  if (ended) return true;
  if (!(durationMs > 0) || !(timeMs > 0)) return false;
  if (timeMs >= durationMs * 0.9) return true;
  return (Array.isArray(creditsAt) ? creditsAt : [creditsAt]).some((sec) => {
    const c = Number(sec) * 1000;
    return c > durationMs * 0.6 && c <= durationMs - 5000 && timeMs > durationMs * 0.5 &&
      timeMs >= c - Math.min(VERA_CREDITS_SLACK_MS, durationMs * 0.02);
  });
}
  /* VERA:MODULE vera/bridge/playback-session.js */
// Pure Playback Session State Machine & Classifiers for Android TV, Android Phone, and iOS.
// Zero DOM/window dependencies; directly importable in Node tests and bundled into dxbi-tv.js.
// Replaces the former window-global resume and start-at-zero handoff flags.

const VERA_SPARE_START_ZERO_TTL_MS = 30000;

const PLAYBACK_PHASES = Object.freeze([
  "idle",
  "preparing",
  "playing",
  "holding_party",
  "closing_saving",
  "closing_resolving",
  "finding_next",
  "restoring",
]);

// Move streams sharing every failed trait after the rest, preserving relative order.
function veraFailOrder(next, traitsByLink, failed) {
  if (!failed || !failed.length || !traitsByLink) return next;
  const same = (link) => { const t = traitsByLink[link.split("?")[0]]; return !!t && failed.every((k) => t.includes(k)); };
  return [...next.filter((link) => !same(link)), ...next.filter(same)];
}

// After a confirmed bandwidth-bound failure, try lighter streams (<= 0.70 * failedMbps) first.
function veraBandwidthOrder(next, ratesByLink, maxMbps) {
  if (!(maxMbps > 0) || !ratesByLink) return next;
  const light = (link) => { const r = ratesByLink[link.split("?")[0]]; return r > 0 && r <= maxMbps; };
  return [...next.filter(light), ...next.filter((link) => !light(link))];
}

// What the same file on another server may do better (StreamRetrySpec.lean, section 8, isMirrorCode). Android's player tells
// of a server it can't reach only while the device is online and a mirror is left (PlayerActivity.kt).
const VERA_MIRROR_RETRY_CODES = new Set([
  "ERROR_CODE_IO_BAD_HTTP_STATUS",
  "ERROR_CODE_IO_FILE_NOT_FOUND",
  "ERROR_CODE_IO_INVALID_HTTP_CONTENT_TYPE",
  "ERROR_CODE_IO_NETWORK_CONNECTION_FAILED",
  "ERROR_CODE_IO_NETWORK_CONNECTION_TIMEOUT",
]);
// (mirrorWaitMs, mirrorRounds: one Play, however many of its copies fail, waits three times 4 s at most for mirrors)
const VERA_MIRROR_WAIT_MS = 4000;
const VERA_MIRROR_ROUNDS = 3;

function isMirrorRetryCode(code) {
  return VERA_MIRROR_RETRY_CODES.has(String(code || "").toUpperCase());
}

/** The mirrors to ask after [failureCode]: at most three that weren't tried, none once [rounds] are spent */
function mirrorRetryLinks(mirrors, { failureCode, tried, rounds = 0 } = {}) {
  if (!Array.isArray(mirrors) || !isMirrorRetryCode(failureCode) || rounds >= VERA_MIRROR_ROUNDS) return [];
  const seen = new Set(tried || []);
  return mirrors.filter((link) => {
    const k = typeof link === "string" ? link.split("?")[0] : "";
    if (!/^#\/player\//.test(k) || seen.has(k)) return false;
    seen.add(k);
    return true;
  }).slice(0, 3);
}

function orderRetryStreams(next, { traitsByLink, failedTraits, ratesByLink, maxRetryMbps, tried } = {}) {
  const seen = tried instanceof Set ? tried : new Set(tried || []);
  return veraBandwidthOrder(
    veraFailOrder(next || [], traitsByLink, failedTraits),
    ratesByLink,
    maxRetryMbps,
  ).filter((link) => /^#\/player\//.test(link) && !seen.has(link.split("?")[0]));
}

function narrowRetryFailure(closing, { veraFailed, traitsOfLabel } = {}) {
  if (!closing) return { failedTraits: null, maxRetryMbps: 0 };
  if (/^ERROR_CODE_(DECOD|AUDIO_TRACK)/.test(veraFailed) && closing.veraRelease && typeof traitsOfLabel === "function") {
    const these = traitsOfLabel(closing.veraRelease);
    if (these.length) {
      closing.veraFailedTraits = closing.veraFailedTraits
        ? closing.veraFailedTraits.filter((k) => these.includes(k))
        : these;
    }
  }
  if (veraFailed === "ERROR_CODE_IO_VERA_BANDWIDTH") {
    const failedKey = String(closing.hash || "").split("?")[0];
    const failedMbps = (closing.veraNextRates && closing.veraNextRates[failedKey]) ||
      ((closing.qualities || []).find((q) => q && q.current)?.mbps || 0);
    if (failedMbps > 0) {
      const ceil = Math.round(failedMbps * 0.70 * 10) / 10;
      closing.veraMaxRetryMbps = closing.veraMaxRetryMbps > 0 ? Math.min(closing.veraMaxRetryMbps, ceil) : ceil;
    }
  }
  return { failedTraits: closing.veraFailedTraits || null, maxRetryMbps: closing.veraMaxRetryMbps || 0 };
}

// The formats the player's cantHandle() hands to another app (PlayerActivity.kt; rev64.test.mjs keeps the two equal).
// Compile-time __VERA_TARGET__ guard strips this set from tv/dxbi-tv.js while keeping it in mobile/dxbi-tv.js.
const VERA_OFFER_ELSEWHERE = (() => {
  if (typeof __VERA_TARGET__ !== "undefined" && __VERA_TARGET__ === "tv") return new Set();
  const VERA_OFFER_ELSEWHERE = new Set(["ERROR_CODE_DECODER_INIT_FAILED", "ERROR_CODE_DECODER_QUERY_FAILED", "ERROR_CODE_DECODING_FAILED",
    "ERROR_CODE_DECODING_FORMAT_UNSUPPORTED", "ERROR_CODE_DECODING_FORMAT_EXCEEDS_CAPABILITIES", "ERROR_CODE_PARSING_CONTAINER_UNSUPPORTED",
    "ERROR_CODE_PARSING_CONTAINER_MALFORMED", "ERROR_CODE_PARSING_MANIFEST_UNSUPPORTED", "ERROR_CODE_AUDIO_TRACK_INIT_FAILED"]);
  return VERA_OFFER_ELSEWHERE;
})();

function isResumeLinkError(code, err) {
  const kind = String(code || "").toUpperCase();
  const message = String(err?.message || err || "").toUpperCase();
  const format = /ERROR_CODE_(?:DECOD|AUDIO_TRACK|PARSING)|FORMAT|CODEC|DECOD|AUDIO[ _-]TRACK/;
  const link = /\b(?:IO|I\/O|HTTP|TIME[ -]?OUT|TIMED OUT|NETWORK|SOURCE|CONNECTION|403|404|410|5\d\d)\b|SERVER REFUSED|FILE NOT FOUND/;
  if (format.test(kind)) return false;
  if (link.test(kind.replace(/_/g, " "))) return true;
  return !format.test(message) && link.test(message.replace(/_/g, " "));
}

// (Vera, REV 144, PickerSpec.lean's countsAgainstKind: only the decoders' or the audio output's failures count against a
// kind of stream, as Chrome's GPU fallback counts GPU crashes alone. A player error code says it; with no code, a
// resumed stream's message naming a decoder, codec, format or audio track that isn't a link's or the network's)
function isDecoderFailure(code, err, resumed) {
  const kind = String(code || "").toUpperCase();
  if (kind) return /^ERROR_CODE_(?:DECOD|AUDIO_TRACK)/.test(kind);
  // (a container or parser that can't read the file is a broken file's, never the decoder's)
  const message = String(err?.message || err || "");
  return !!resumed && /decod|codec|audio[ _-]track|format (?:isn't|is not|not) supported|unsupported (?:\w+ )?format/i.test(message)
    && !/extractor|container|malformed|unrecognized|pars(?:e|er|ing)/i.test(message) && !isResumeLinkError(code, err);
}

// (Vera: the server said the link itself is gone or forbidden (HTTP 403, 404 or 410), not a dropped connection)
function isGoneLinkError(code, err) {
  const text = `${code || ""} ${err?.message || err || ""}`.toUpperCase().replace(/_/g, " ");
  return /\b(?:403|404|410)\b|FORBIDDEN|NOT FOUND|\bGONE\b/.test(text);
}

// What a failed close says about its link, which decides how long it's skipped (route-health.js failLimit): "gone" (403, 404
// or 410), "broken" (the file, or the decoder that couldn't play it), or "" when it doesn't say.
function failureKind(code, err) {
  if (isResumeLinkError(code, err)) return isGoneLinkError(code, err) ? "gone" : "";
  const broken = /ERROR_CODE_(?:DECOD|AUDIO_TRACK|PARSING)|FORMAT|CODEC|DECOD|AUDIO[ _-]TRACK|EXTRACTOR|CONTAINER|MANIFEST|MALFORMED/i;
  return broken.test(String(code || err?.message || err || "")) ? "broken" : "";
}

function classifyFailure({ code, message, isPhone = true, resumed = false } = {}) {
  const linkError = isResumeLinkError(code, message);
  const decoderFailure = isDecoderFailure(code, message, resumed);
  const goneLinkError = isGoneLinkError(code, message);
  const transientLinkError = linkError && !goneLinkError;
  const offerOtherApp = (typeof __VERA_TARGET__ === "undefined" || __VERA_TARGET__ === "mobile")
    && !!isPhone && !resumed && VERA_OFFER_ELSEWHERE.has(code);
  return {
    isResumeLinkError: linkError,
    isDecoderFailure: decoderFailure,
    isGoneLinkError: goneLinkError,
    isTransientLinkError: transientLinkError,
    offerOtherApp,
  };
}

function classifyCloseOutcome({ error, veraFailed, veraResumed, veraRendered, playedMs }) {
  const linkError = !!error && isResumeLinkError(veraFailed, error);
  const transient = linkError && !isGoneLinkError(veraFailed, error);
  const lateDrop = transient && !!veraRendered && playedMs >= 10000;
  const played10 = (!error || lateDrop) && !!veraRendered && playedMs >= 10000;
  const closeFailed = !!error && !lateDrop;
  const closeTransient = closeFailed && transient;
  const kind = closeFailed && !transient ? failureKind(veraFailed, error) : "";
  return { linkError, transient, lateDrop, played10, closeFailed, closeTransient, kind };
}

// Pure decision helper for veraContinueCheck (REV 67 / REV 140).
function shouldCheckContinueWatching({
  isPhone,
  closing,
  timeMs,
  durationMs,
  ended,
  error,
  next,
  currentViewer = "",
  logEnabled = false,
}) {
  if (!isPhone || !closing || !closing.veraTitle || !logEnabled) return null;
  if (String(currentViewer || "") !== String(closing.viewer || "")) return null;
  const finished = veraFinished(timeMs, durationMs, ended, error, [closing.creditsAt, closing.veraPlayerCreditsAt]);
  if (finished || next || !(Number.isFinite(closing.veraPlayedMs) && closing.veraPlayedMs >= 60000)) return null;
  const title = closing.veraLogTitle || closing.veraTitle;
  const owner = {
    viewer: closing.viewer,
    account: typeof closing.veraLogAccount === "string" ? closing.veraLogAccount : undefined,
  };
  return { id: closing.veraTitle, title, owner };
}

// The film or episode a player route is for: its video ("#/player/<stream>/<addon>/<addon>/<type>/<id>/<video>"),
// else the title's own id (a film's route can end there).
function veraRouteVideoId(hash) {
  const parts = String(hash || "").split("?")[0].split("/");
  if (parts[1] !== "player") return "";
  const decode = (part) => { try { return decodeURIComponent(part || ""); } catch (_) { return part || ""; } };
  return decode(parts[7]) || decode(parts[6]) || "";
}

function veraDetailRouteForPlayer(hash) {
  const parts = String(hash || "").split("?")[0].split("/").map((p) => {
    try { return decodeURIComponent(p); } catch (_) { return p; }
  });
  if (parts[1] !== "player" || !parts[5] || !parts[6]) return "";
  const suffix = parts[7] && parts[7] !== parts[6] ? `/${encodeURIComponent(parts[7])}` : "";
  return `#/detail/${encodeURIComponent(parts[5])}/${encodeURIComponent(parts[6])}${suffix}`;
}

function matchesNextDetail(hash, target) {
  if (!target || !target.type || !target.metaId) return false;
  const parts = String(hash || "").split("?")[0].split("/").map((p) => {
    try { return decodeURIComponent(p); } catch (_) { return p; }
  });
  return parts[1] === "detail" && parts[2] === target.type && parts[3] === target.metaId && (!parts[4] || parts[4] === target.videoId);
}

function parseDetailRoute(hash) {
  const parts = String(hash || "").split("?")[0].split("/").map((p) => {
    try { return decodeURIComponent(p); } catch (_) { return p; }
  });
  return parts[1] === "detail" && parts[2] && parts[3]
    ? { type: parts[2], id: parts[3], videoId: parts[4] || "" }
    : null;
}

// The player closed for a stream a slow connection was offered (Android: PlaybackBus.veraSwitchMaxMbps, veraSwitchSlowStart, veraSwitchSource):
// the most that may play instead, in Mbit/s, whether the loading screen offered it, and whether it's an exact alternate source.
function veraOfferOf(close) {
  const maxMbps = Number(close?.veraSwitchMaxMbps);
  const offer = {
    maxMbps: maxMbps > 0 && Number.isFinite(maxMbps) ? maxMbps : 0,
    slowStart: close?.veraSwitchSlowStart === true,
    ...(close?.veraSwitchSource === true ? { source: true } : {}),
    ...(close?.veraSwitchExact === true ? { exact: true } : {}),
  };
  return close?.veraSwitch && (offer.maxMbps || offer.slowStart || offer.source || offer.exact) ? offer : null;
}

/** Where the stream that takes [closing]'s place goes on: where that one got to; 0 when it was at 0:00 on purpose
 *  (Restart, or it played and was brought back there); where it was to start when it never got going. -1: not known
 *  (PlaybackProgressSpec.lean, retryStart). */
function retryStart(closing, timeMs = 0, rendered = false) {
  if (timeMs > 0) return timeMs;
  if (closing?.veraFromZero || rendered || closing?.veraLastTick?.time === 0) return 0;
  return closing?.startMs > 0 ? closing.startMs : -1;
}

function createPlaybackSession({ now = () => Date.now(), spareZeroTtlMs = VERA_SPARE_START_ZERO_TTL_MS } = {}) {
  let armedLaunch = null;
  let spareStartFor = null;
  let switchedAt = null;
  let active = null;
  let restoring = false;
  let phase = "idle";
  const cancelledTokens = new Set();

  function derivePhase(h, isRes) {
    if (!h) return "idle";
    if (isRes) return "restoring";
    if (h.pending) return "preparing";
    if (h.veraClosed) {
      if (typeof h.findingNext === "function") return "finding_next";
      return h.savingClose ? "closing_saving" : "closing_resolving";
    }
    if (h.partyRoute) return "holding_party";
    return "playing";
  }

  function markCalledOff(token) {
    const t = Number(token) || 0;
    if (t > 0) {
      cancelledTokens.add(t);
      if (cancelledTokens.size > 16) cancelledTokens.delete(cancelledTokens.values().next().value);
    }
    return t;
  }

  function isCalledOff(token) {
    const t = Number(token) || 0;
    return t > 0 && cancelledTokens.has(t);
  }

  function discardLaunch() {
    const previous = armedLaunch;
    armedLaunch = null;
    if (previous && switchedAt?.hash === previous.hash) switchedAt = null;
    return previous;
  }

  function armLaunch({
    hash,
    nextToken = 0,
    target,
    veraCastAuto,
    savedReplay,
    viewer,
    fromStart = false,
    resume = null,
    switched,
    manual,
    next,
    activeHandoff,
  } = {}) {
    const tok = Number(nextToken) || 0;
    const curActive = activeHandoff !== undefined ? activeHandoff : active;
    if (tok && isCalledOff(tok)) return { armed: false, reason: "calledOff", replaced: null };
    if (tok && armedLaunch?.hash === hash && armedLaunch.nextToken === tok) {
      return { armed: false, reason: "duplicate", replaced: null };
    }
    if (tok && curActive?.hash === hash && (curActive.requestToken || curActive.nextToken) === tok && !curActive.veraClosed) {
      return { armed: false, reason: "active", replaced: null };
    }
    const replaced = discardLaunch();
    // An explicit play or resume decides its own start point; one kept for a spare stream is cleared.
    spareStartFor = null;
    const cleanResume = resume && typeof resume === "object" ? resume : null;
    armedLaunch = {
      hash,
      token: tok,
      nextToken: tok,
      target,
      veraCastAuto: veraCastAuto === undefined ? undefined : !!veraCastAuto,
      savedReplay,
      viewer,
      fromStart: !cleanResume && !!fromStart,
      resume: cleanResume,
      manual,
      // (Play Next: { toldAt, prepared }, when the page heard of the close and what next-prepared.js kept for this link)
      ...(next ? { next } : {}),
    };
    if (switched !== undefined) switchedAt = switched;
    return { armed: true, reason: null, replaced, launch: armedLaunch };
  }

  function consumeLaunch(hash, fallbackViewer = "") {
    if (armedLaunch?.hash === hash) {
      const launch = armedLaunch;
      armedLaunch = null;
      const viewer = launch.viewer ?? fallbackViewer;
      const nextToken = launch.nextToken || 0;
      const rawResume = launch.resume;
      const resume = rawResume && rawResume.link === hash && rawResume.viewer === viewer && (rawResume.nextToken || 0) === nextToken
        ? rawResume
        : null;
      const startZero = !resume && !!launch.fromStart;
      return {
        matched: true,
        discarded: null,
        hash,
        nextToken,
        target: launch.target,
        veraCastAuto: launch.veraCastAuto,
        savedReplay: launch.savedReplay,
        viewer,
        resume,
        startZero,
        manual: launch.manual,
        ...(launch.next ? { next: launch.next } : {}),
      };
    }
    const discarded = discardLaunch();
    return {
      matched: false,
      discarded,
      hash,
      nextToken: 0,
      target: undefined,
      veraCastAuto: undefined,
      savedReplay: undefined,
      viewer: fallbackViewer,
      resume: null,
      startZero: false,
    };
  }

  function supersede(hash, nextToken = 0) {
    const t = markCalledOff(nextToken);
    // Tokenless cancel (t === 0) clears any queued launch regardless of the active handoff's hash,
    // while still honoring `hash` for Quality-switch cleanup below.
    const pendingMatch = !!(armedLaunch && (!t || armedLaunch.nextToken === t));
    let clearedLaunch = null;
    if (pendingMatch) {
      clearedLaunch = armedLaunch;
      armedLaunch = null;
    } else if (hash && armedLaunch?.hash === hash && armedLaunch.fromStart) {
      armedLaunch.fromStart = false;
    }
    const matchHash = (clearedLaunch && clearedLaunch.hash) || hash || "";
    if (switchedAt && ((hash && switchedAt.hash === hash) || (clearedLaunch?.hash && switchedAt.hash === clearedLaunch.hash))) {
      switchedAt = null;
    }
    return { token: t, pendingMatch, clearedLaunch, requestedHash: matchHash };
  }

  function cancel() {
    spareStartFor = null;
    restoring = false;
    phase = "idle";
    const discarded = discardLaunch();
    const previous = active;
    active = null;
    return { discarded, previous };
  }

  function clearResume() {
    spareStartFor = null;
    if (armedLaunch) {
      armedLaunch.fromStart = false;
      armedLaunch.resume = null;
    }
  }

  function takePendingResume(hash) {
    if (!armedLaunch?.resume || armedLaunch.resume.link !== hash) return null;
    const r = armedLaunch.resume;
    armedLaunch.resume = null;
    return r;
  }

  /** Kept for the spare stream Vera tries next for [closing]'s video: where it starts ([ms] -1: not known) */
  function carryStartOnSpare(closing, ms, at = now()) {
    spareStartFor = closing ? { videoId: closing.videoId, viewer: closing.viewer, ms, until: at + spareZeroTtlMs } : null;
  }

  /** What was kept, once, when this start is that spare's; else null */
  function takeSpareStart({ pending, videoId, viewer, now: at = now() } = {}) {
    const kept = spareStartFor;
    if (pending?.resume || !kept || kept.videoId !== videoId || kept.viewer !== viewer || kept.until <= at) return null;
    spareStartFor = null;
    return kept;
  }

  // (M5: the Restart's own request (pending.startZero), never a Resume's)
  function shouldStartAtZero({ pending } = {}) {
    return !pending?.resume && pending?.startZero === true;
  }

  function canReplaySaved(currentHash, hasActive) {
    const activeNow = hasActive !== undefined ? !!hasActive : !!active;
    return !activeNow && !armedLaunch && !/^#\/player\//.test(String(currentHash || ""));
  }

  function setSwitched(switched) {
    switchedAt = switched || null;
  }

  function consumeSwitched(hash, viewer) {
    const matched = switchedAt?.hash === hash && switchedAt.viewer === viewer ? switchedAt : null;
    switchedAt = null;
    return matched;
  }

  function getSwitched() {
    return switchedAt;
  }

  function setActive(h) {
    active = h || null;
    if (!active) restoring = false;
    phase = derivePhase(active, restoring);
  }

  function clearActive() {
    const previous = active;
    active = null;
    restoring = false;
    phase = "idle";
    return previous;
  }

  function getActive() {
    return active;
  }

  function getPhase() {
    phase = derivePhase(active, restoring);
    return phase;
  }

  function isActive(target) {
    return !!target && active === target;
  }

  function matchesPlayback(playbackId) {
    return !!(active && !active.pending && playbackId && active.playbackId === playbackId);
  }

  function beginPrepare(pending) {
    active = pending || null;
    restoring = false;
    phase = active ? "preparing" : "idle";
    return active;
  }

  function promotePlaying(nextHandoff) {
    active = nextHandoff || null;
    restoring = false;
    phase = active ? (active.partyRoute ? "holding_party" : "playing") : "idle";
    return active;
  }

  function beginRestoring(restored) {
    active = restored || null;
    restoring = !!active;
    phase = active ? "restoring" : "idle";
    return active;
  }

  function finishRestoring() {
    restoring = false;
    phase = derivePhase(active, false);
    return phase;
  }

  function isRestoring() {
    return restoring;
  }

  function beginClosing(closing, { saving = false, nextToken = 0 } = {}) {
    if (!closing) return false;
    if (nextToken) closing.veraNextToken = nextToken;
    closing.veraClosed = true;
    closing.savingClose = !!saving;
    if (active === closing) {
      restoring = false;
      phase = saving ? "closing_saving" : "closing_resolving";
    }
    return true;
  }

  function finishSavingClose(closing) {
    if (!closing) return false;
    closing.savingClose = false;
    if (active === closing) phase = derivePhase(closing, restoring);
    return true;
  }

  function setFindingNext(closing, matcher) {
    if (!closing) return false;
    closing.findingNext = matcher || null;
    if (active === closing) phase = derivePhase(closing, restoring);
    return true;
  }

  function holdPartyRoute(playing, route) {
    if (!playing || !route) return false;
    if (active !== playing) active = playing;
    playing.partyRoute = route;
    restoring = false;
    phase = "holding_party";
    return true;
  }

  function releasePartyRoute(playing, route) {
    if (!playing || playing.partyRoute !== route) return false;
    playing.partyRoute = null;
    if (active === playing) phase = derivePhase(playing, restoring);
    return true;
  }

  function peekLaunch() {
    return armedLaunch;
  }

  function getSpareStart() {
    return spareStartFor;
  }

  return {
    armLaunch,
    consumeLaunch,
    discardLaunch,
    peekLaunch,
    cancel,
    supersede,
    markCalledOff,
    isCalledOff,
    canReplaySaved,
    clearResume,
    takePendingResume,
    carryStartOnSpare,
    takeSpareStart,
    shouldStartAtZero,
    setSwitched,
    consumeSwitched,
    getSwitched,
    setActive,
    clearActive,
    getActive,
    getPhase,
    isActive,
    matchesPlayback,
    beginPrepare,
    promotePlaying,
    beginRestoring,
    finishRestoring,
    isRestoring,
    beginClosing,
    finishSavingClose,
    setFindingNext,
    holdPartyRoute,
    releasePartyRoute,
    getSpareStart,
  };
}
  /* VERA:MODULE vera/core/adult-safety.js */
// Adult safety (P0-A): the one rule every last playback decision applies (phone Play, Play Next, player retries
// and Quality, saved and new downloads, library files, Watch Party matching, desktop rows). Proved in
// vera/proofs/AdultSafetySpec.lean; change the proof first.
// Directly importable as an ES module and synced into dxbi.plugin.js via `node vera/sync-modules.mjs`.
//
// Interface (for every caller, including Search/Reco lanes composing with it):
//   veraAdultOptIn()                      -> boolean: the current viewer's 18+ opt-in (false for kids, age caps,
//                                            no viewer). Reads veraSearch.allowAdult() at call time, never a copy.
//   veraAdultTitleClass(meta)             -> "adult" | "clean" | "unknown" ("unknown": no details loaded, a stub,
//                                            or the lookup failed; never treated as clean).
//   veraAdultVerdict({ allowAdult, title, marked })
//                                         -> "allow" | "deny" | "unavailable". "deny": explicitly not for this
//                                            viewer; "unavailable": not known yet (look the title up first).
//                                            A "deny" for a title not looked up yet isn't final either: the marker
//                                            may be the title's own word (AdultSafetySpec lookedUp).
//                                            Neither plays. With 18+ off only a clean title's unmarked stream is
//                                            "allow".
//   veraAdultDenial(verdict)              -> { veraDenied: verdict, message } for a native caller to show, or null
//                                            for "allow".
//   veraAdultPass(link, verdict)          -> keeps a yes given with 18+ off for 10 s; any other verdict ends it.
//                                            veraAdultPassHolds(link): the link may start without another check.
//   veraAdultStartVerdict(dx, link, { meta, destinations, ms })
//                                         -> checks the link and any new destinations together. Only unchanged links
//                                            may reuse a pass. No answer in time is "unavailable".
//   veraAdultStored(title, marked)        -> "adult" | "clean" | "legacy": what a new download stores (Downloads.kt
//                                            "veraAdult"); offline with 18+ off only "clean" plays.
//   veraAdultFound(title, marked)         -> "adult" | "clean" | null: what phone.veraSavedLink reports online as a
//                                            download's class (AdultSafetySpec foundStored); null when the title
//                                            isn't known, so a legacy download is never reclassified from that.
//   VERA_ADULT_VERIFY_MESSAGE             -> the offline message for a download saved before P0 (no classification).
//
// Stream-level helpers live with the picker (vera/picker/normalize.js) because they read the picker's markers:
//   veraStreamAdultMarked(st, meta, { videoId }) / veraStreamAdultVerdict(st, meta, { videoId, allowAdult })
//                                         (videoId: the episode, whose own title may hold a marker word)
//   veraItemAdultVerdict(item, meta, { videoId })
//                                         -> the verdict for a listed { st, d } item now
//   veraReadyMeta(state)                  -> a Stremio state's Ready title details, else null
//   veraAdultTitleLookup(type, metaId)    -> async: the title's details (open page, else addons), null on failure
//   veraPlayerLinkVerdict(link, { meta }) -> async { verdict, st, meta } for a "#/player/..." link, by the viewer's
//                                            setting as it answers

const VERA_ADULT_VERIFY_MESSAGE = "Connect once to verify this download";
const VERA_ADULT_DENIED_MESSAGE = "That isn't available on this profile.";
const VERA_ADULT_UNAVAILABLE_MESSAGE = "Couldn't check that title. Try again.";

const _VERA_ADULT_GENRE_RE = /^(?:adult|hentai|porn|porno|pornography|pornographic|xxx|nsfw)$/i;
const _VERA_ADULT_CERT_RE = /^(?:xxx|rx)$/i;

function veraAdultOptIn() {
  try {
    return typeof veraSearch !== "undefined" && !!veraSearch && typeof veraSearch.allowAdult === "function" && veraSearch.allowAdult() === true;
  } catch (_) {
    return false;
  }
}

// Whether one of these addon addresses is an 18+ addon's. null: one of them isn't among the addons, so nobody can say.
function veraAdultAddons(addons, urls) {
  const found = urls.map((url) => (Array.isArray(addons) ? addons.find((one) => one?.transportUrl === url) : null));
  if (found.some((one) => one && veraAdultTitleMarked(one.manifest))) return true;
  return found.every(Boolean) ? false : null;
}

// (AdultSafetySpec Section 12) A link allowed with 18+ off is a clean title's: that yes stands for a moment, whoever watches.
const _veraAdultPasses = new Map();
const _veraAdultLinkKey = (link) => String(link || "").replace(/^#/, "");

function veraAdultPass(link, verdict, sourceChecked = false) {
  const key = _veraAdultLinkKey(link);
  _veraAdultPasses.delete(key);
  if (verdict !== "allow" || veraAdultOptIn()) return;
  // Only an actual provider lookup can grant an addon URL a shortcut at handoff.
  if (!sourceChecked && typeof core === "function" && /^player\/[^/]+\/https?(?:%3a|:)/i.test(key)) return;
  _veraAdultPasses.set(key, Date.now() + 10000);
  if (_veraAdultPasses.size > 8) _veraAdultPasses.delete(_veraAdultPasses.keys().next().value);
}

function veraAdultPassHolds(link) {
  return Date.now() < (_veraAdultPasses.get(_veraAdultLinkKey(link)) || 0);
}

// (AdultSafetySpec Section 12) (the app gives up on its Play after 20 s)
async function veraAdultStartVerdict(dx, link, { meta, destinations = [], ms = 17000 } = {}) {
  const on = dx?.veraAdultOn?.() === true;
  // (the player's own details can say what an earlier look didn't: they come before a pass)
  if (!on && veraAdultTitleMarked(meta)) return "deny";
  if (typeof dx?.veraLinkVerdict !== "function") return "unavailable";
  if (!destinations.length && dx.veraLinkHolds?.(link) === true) return "allow";
  let timer;
  try {
    const verdict = await Promise.race([
      dx.veraLinkVerdict(link, { meta, destinations }),
      new Promise((resolve) => { timer = setTimeout(resolve, ms); }),
    ]);
    if (on && dx.veraAdultOn?.() !== true && verdict === "allow") return "deny";
    return verdict === "allow" || verdict === "deny" ? verdict : "unavailable";
  } catch (_) {
    return "unavailable";
  } finally {
    clearTimeout(timer);
  }
}

// The names of a title's genres. An addon gives them as `genres` (text, or { id, name } as TheTVDB and TMDB do);
// Stremio's core hands them on as `links` of the category "Genres" and leaves `genres` out, so both are read. Older
// addons say `genre`.
function veraAdultGenres(meta) {
  if (!meta || typeof meta !== "object") return [];
  const genres = ["genres", "genre"].flatMap((k) => (Array.isArray(meta[k]) ? meta[k] : [meta[k]]));
  const links = Array.isArray(meta.links) ? meta.links.filter((l) => l && l.category === "Genres") : [];
  return genres.concat(links).map((g) => String((g && typeof g === "object" ? g.name : g) || "").trim()).filter(Boolean);
}

function veraAdultGenreMarked(meta) {
  return veraAdultGenres(meta).some((g) => _VERA_ADULT_GENRE_RE.test(g));
}

// Whether a title's own details say it's adult: an explicit flag, an adult genre or an adult certificate.
function veraAdultTitleMarked(meta) {
  if (!meta || typeof meta !== "object") return false;
  return !!(
    meta.adult === true || meta.isAdult === true ||
    // (an addon's own flag, as Search and Reco read it: vera/reco/host.js, vera/search/index.js)
    (meta.behaviorHints && typeof meta.behaviorHints === "object" && meta.behaviorHints.adult === true) ||
    veraAdultGenreMarked(meta) ||
    [meta.certification, meta.rated].some((c) => _VERA_ADULT_CERT_RE.test(String(c || "").trim()))
  );
}

function veraAdultTitleClass(meta) {
  if (!meta || typeof meta !== "object" || Array.isArray(meta)) return "unknown";
  if (veraAdultTitleMarked(meta)) return "adult";
  // (a stub such as { id, type, name: "", genres: [] } from a lookup that found nothing says nothing about the title)
  const named = typeof meta.name === "string" && meta.name.trim() !== "";
  return named || veraAdultGenres(meta).length > 0 ? "clean" : "unknown";
}

function veraAdultVerdict({ allowAdult = false, title = "unknown", marked = false } = {}) {
  const allow = allowAdult === true;
  const m = marked === true;
  if (title === "adult") return allow ? "allow" : "deny";
  if (title === "clean") return m ? "deny" : "allow";
  if (allow) return m ? "unavailable" : "allow";
  return m ? "deny" : "unavailable";
}

// (AdultSafetySpec storedAtSave) What a download keeps about itself: "clean" only for a title known clean and a file
// with no marker; "legacy" (nothing known) when the title couldn't be looked up, as for downloads saved before P0.
function veraAdultStored(title, marked) {
  if (title === "adult") return "adult";
  if (title === "clean") return marked === true ? "adult" : "clean";
  return "legacy";
}

// (AdultSafetySpec foundStored) The class a connected check reports for a download: veraAdultStored's, never "legacy"
function veraAdultFound(title, marked) {
  const s = veraAdultStored(title, marked);
  return s === "clean" || s === "adult" ? s : null;
}

function veraAdultDenial(verdict) {
  if (verdict === "allow") return null;
  const v = verdict === "deny" ? "deny" : "unavailable";
  return { veraDenied: v, message: v === "deny" ? VERA_ADULT_DENIED_MESSAGE : VERA_ADULT_UNAVAILABLE_MESSAGE };
}
  /* VERA:MODULE vera/bridge/plugin-adapter.js */
// Injectable Plugin & Engine Adapter for vera/bridge/playback.js.
// Centralizes all window.__dxbi, window.__dxbi.phone, window.__dxbiEngine, window.veraLog, and
// window.__veraSaved interactions behind cohesive sub-capabilities so playback.js stays decoupled
// and tests can supply a fake adapter.

function createPluginAdapter({ win: window = globalThis } = {}) {
  const log = () => window?.veraLog || null;
  const eng = () => window?.__dxbiEngine || null;

  const viewer = {
    current: () => {
      const dx = window.__dxbi;
      return (dx && dx.veraViewer && dx.veraViewer()) || "";
    },
    rawCurrent: () => window.__dxbi?.veraViewer?.(),
    // (the viewer's own Stremio profile; "" when there are none)
    profile: () => window.__dxbi?.veraViewerProfile?.() || "",
    resumeGeneration: () => window.__dxbi?.veraResumeGeneration?.(),
    resumeAccount: () => {
      try { return String(window.__dxbi?.veraResumeAccount?.() || ""); } catch (_) { return ""; }
    },
    resumeAccountStrict: () => {
      const dx = window.__dxbi;
      if (typeof dx?.veraResumeAccount !== "function") return null;
      try { return String(dx.veraResumeAccount() || ""); } catch (_) { return null; }
    },
    phoneAccent: () => {
      try {
        const dx = window.__dxbi;
        return (dx && dx.phone && typeof dx.phone.viewers === "function" && dx.phone.viewers().accent) || "";
      } catch (_) {
        return "";
      }
    },
    calledOff: (hash, token) => window.__dxbi?.phone?.veraCalledOff?.(hash, token),
    isKids: () => {
      try { return !!window.__dxbi?.veraIsKids?.(); } catch (_) { return false; }
    },
    kidsAllowed: async (type, id) => {
      const dx = window.__dxbi;
      if (typeof dx?.veraKidsAllowed !== "function") return true;
      try { return !!(await dx.veraKidsAllowed(type, id)); } catch (_) { return false; }
    },
  };

  const resume = {
    playing: (videoId, hash, opts) => {
      try { window.__dxbi?.veraResumePlaying?.(videoId, hash, opts); } catch (_) { /* native playback has already started */ }
    },
    routeFailed: (videoId, hash, viewerId) => {
      try { window.__dxbi?.veraResumeRouteFailed?.(videoId, hash, viewerId); } catch (_) { /* fall back even if storage fails */ }
    },
    routeBrief: (videoId, hash, viewerId) => {
      try { window.__dxbi?.veraResumeRouteBrief?.(videoId, hash, viewerId); } catch (_) { /* fall back anyway */ }
    },
  };

  const streams = {
    choices: (videoId, hash) => {
      const dx = window.__dxbi;
      return (dx && dx.veraStreamChoices && dx.veraStreamChoices(videoId, hash)) || [];
    },
    tvChoices: (videoId, hash) => window.__dxbi?.veraTvStreamChoices?.(videoId, hash) || [],
    // (what a slow connection can be offered: the player's own list, not the Quality menu's)
    lighter: (videoId, hash) => window.__dxbi?.veraLighterStreams?.(videoId, hash) || [],
    order: (videoId) => window.__dxbi?.veraStreamOrder?.(videoId) || [],
    mirrors: (videoId, link, opts) => window.__dxbi?.veraStreamMirrors?.(videoId, link, opts) || [],
    traits: (videoId, links) => window.__dxbi?.veraStreamTraits?.(videoId, links) || {},
    rates: (videoId, links) => window.__dxbi?.veraStreamRates?.(videoId, links) || {},
    traitsOfLabel: (label) => {
      try { return window.__dxbi?.veraTraitsOfLabel?.(label) || []; } catch (_) { return []; }
    },
    runtimeOf: (meta, videoId, type) => window.__dxbi?.veraRuntimeOf?.(meta, videoId, type) || 0,
    soundOfLabel: (label) => window.__dxbi?.veraSoundOfLabel?.(label) || "",
    resolvedUrl: (url) => {
      const dx = window.__dxbi;
      return dx && typeof dx.veraResolvedUrl === "function" ? dx.veraResolvedUrl(url) : "";
    },
    streamMime: (url) => {
      const dx = window.__dxbi;
      return dx && typeof dx.veraStreamMime === "function" ? dx.veraStreamMime(url) : "";
    },
    hasQualityLink: () => typeof window.__dxbi?.veraQualityLink === "function",
    qualityLink: (link, opts) => {
      const dx = window.__dxbi;
      if (!dx?.veraQualityLink) return link;
      return opts === undefined ? dx.veraQualityLink(link) : dx.veraQualityLink(link, opts);
    },
    retried: (link) => {
      try { window.__dxbi?.veraRetried?.(link); } catch (_) { /* plays without being kept */ }
    },
    hasPlayed: () => typeof window.__dxbi?.veraPlayed === "function",
    played: (played10, failed, opts) => {
      const dx = window.__dxbi;
      if (!dx?.veraPlayed) return null;
      return opts === undefined ? dx.veraPlayed(played10, failed) : dx.veraPlayed(played10, failed, opts);
    },
    playNote: (label, failed) => {
      const dx = window.__dxbi;
      if (!dx?.veraPlayNote) return;
      try { dx.veraPlayNote(label, failed); } catch (_) { /* playback can continue without the note */ }
    },
    hasTvPlaying: () => typeof window.__dxbi?.veraTvPlaying === "function",
    tvPlaying: (videoId, hash, opts) => window.__dxbi?.veraTvPlaying?.(videoId, hash, opts),
    hasQuickPlayNext: (isPhone) => {
      const dx = window.__dxbi;
      return !!(dx && (isPhone ? (dx.veraQuickPlayNext || dx.quickPlayNext) : dx.veraQuickPlayNext));
    },
    hasScopedQuickPlayNext: () => typeof window.__dxbi?.veraQuickPlayNext === "function",
    quickPlayNext: (isPhone, videoId, hash, opts) => {
      const dx = window.__dxbi;
      if (!dx) return null;
      if (opts !== undefined && dx.veraQuickPlayNext) return dx.veraQuickPlayNext(videoId, hash, opts);
      if (!isPhone) return dx.veraQuickPlayNext?.(videoId, hash);
      return dx.veraQuickPlayNext ? dx.veraQuickPlayNext() : dx.quickPlayNext?.();
    },
    hints: (stream) => window.__dxbi?.streamHints?.(stream) || {},
    // (P0-A HIGH 1) What a download of [stream] would keep about itself: "clean" | "adult" | "legacy". A plugin
    // without the check, or one that fails, is "legacy": never stored as clean.
    adultStored: (stream, meta, videoId) => {
      const dx = window.__dxbi;
      if (typeof dx?.veraAdultStoredOf !== "function") return "legacy";
      try {
        const s = dx.veraAdultStoredOf(stream, meta, videoId);
        return s === "clean" || s === "adult" ? s : "legacy";
      } catch (_) {
        return "legacy";
      }
    },
    hasFindStream: () => typeof window.__dxbi?.findStream === "function",
    findStream: (media, stillWanted, opts) => window.__dxbi?.findStream?.(media, stillWanted, opts),
    // (the last check as a video starts: AdultSafetySpec Section 12)
    adultTitle: (meta, videoId) => window.__dxbi?.veraAdultTitleOf?.(meta, videoId) ?? meta?.name ?? "",
    startVerdict: (link, opts) => veraAdultStartVerdict(window.__dxbi, link, opts),
    // (the viewer's 18+ setting now)
    adultOn: () => window.__dxbi?.veraAdultOn?.() === true,
    // (P0-A, AdultSafetySpec playAnswer) one player link checked now against its title: "allow" | "deny" |
    // "unavailable". A plugin without the check, or one that fails, is "unavailable": never played as allowed.
    linkVerdict: async (link, opts) => {
      const dx = window.__dxbi;
      if (typeof dx?.veraLinkVerdict !== "function") return "unavailable";
      try {
        const v = await dx.veraLinkVerdict(link, opts);
        return v === "allow" || v === "deny" ? v : "unavailable";
      } catch (_) {
        return "unavailable";
      }
    },
  };

  const nextUp = {
    delay: () => {
      const dx = window.__dxbi;
      return (dx && (dx.veraUpNext ? dx.veraUpNext() : dx.settings && dx.settings.upNext)) || "10";
    },
    apiFor: (isPhone) => {
      const dx = window.__dxbi;
      return isPhone ? (dx && dx.phone) : dx;
    },
    tick: (isPhone, timeMs, durationMs, playbackId, creditsAtSec, nextCardSec) => {
      const nextApi = nextUp.apiFor(isPhone);
      if (!nextApi || !nextApi.veraNextTick) return;
      try { nextApi.veraNextTick(timeMs, durationMs, playbackId, creditsAtSec, nextCardSec); }
      catch (err) { console.warn("[Vera] next episode pick", err); }
    },
    hasPeek: (isPhone) => typeof nextUp.apiFor(isPhone)?.veraNextPeek === "function",
    peek: (isPhone, playbackId, opts) => nextUp.apiFor(isPhone)?.veraNextPeek?.(playbackId, opts) ?? null,
    peekAsync: (isPhone, timeoutMs, opts) => {
      const nextApi = nextUp.apiFor(isPhone);
      return typeof nextApi?.veraNextPeekAsync === "function"
        ? nextApi.veraNextPeekAsync(timeoutMs, opts)
        : Promise.resolve(null);
    },
    commit: (isPhone, candidate) => {
      const nextApi = nextUp.apiFor(isPhone);
      return candidate && typeof nextApi?.veraNextCommit === "function"
        ? (nextApi.veraNextCommit(candidate) || null)
        : null;
    },
    link: (isPhone, opts) => nextUp.apiFor(isPhone)?.veraNextLink?.(opts) ?? null,
    linkAsync: (isPhone, timeoutMs, opts) => {
      const nextApi = nextUp.apiFor(isPhone);
      return typeof nextApi?.veraNextLinkAsync === "function"
        ? nextApi.veraNextLinkAsync(timeoutMs, opts)
        : Promise.resolve(null);
    },
    savedNext: (hash) => {
      const after = window.__veraSaved || {};
      return hash && Object.prototype.hasOwnProperty.call(after, hash) ? after[hash] : null;
    },
  };

  const party = {
    hasInfo: () => typeof window.__dxbi?.partyInfo === "function",
    info: () => {
      const dx = window.__dxbi;
      return dx && typeof dx.partyInfo === "function" ? dx.partyInfo() : null;
    },
    isGuest: () => {
      const info = party.info();
      return !!(info && !info.host);
    },
    isHost: () => !!(party.info()?.host),
    note: (kind, details) => {
      try { window.__dxbi?.veraPartyNote?.(kind, details); } catch (_) { /* a diagnostic never gets in the way */ }
    },
  };

  const diagnostics = {
    note: (text) => {
      try {
        const dx = window.__dxbi;
        if (dx && typeof dx.note === "function") dx.note(`[TV] ${text}`);
        else console.info("[dx.bi TV]", text);
      } catch (_) { /* never in the way */ }
    },
    settings: () => {
      const dx = window.__dxbi;
      return (dx && dx.settings) || null;
    },
    statsPlayed: (seconds) => {
      const dx = window.__dxbi;
      if (window.__dxbiEngine && dx && dx.statsPlayed) dx.statsPlayed(seconds);
    },
    // The watch diary's input (vera/stats/plays.js)
    diaryStart: (session) => { window.__dxbi?.diaryStart?.(session); },
    diaryProgress: (tick) => { window.__dxbi?.diaryProgress?.(tick); },
    diaryClose: (end) => { window.__dxbi?.diaryClose?.(end); },
    openTrailer: (opts) => {
      const dx = window.__dxbi;
      if (dx && dx.openTrailer) {
        dx.openTrailer(opts);
        return true;
      }
      return false;
    },
    titleColourOf: (url) => {
      const dx = window.__dxbi;
      return dx && dx.titleColourOf ? dx.titleColourOf(url) : null;
    },
    hasSkipSegments: () => typeof window.__dxbi?.skipSegments === "function",
    skipSegmentsCached: (videoId) => {
      const dx = window.__dxbi;
      return dx && dx.skipSegmentsCached ? dx.skipSegmentsCached(videoId) : null;
    },
    skipSegments: (type, metaId, videoId, opts) => window.__dxbi?.skipSegments?.(type, metaId, videoId, opts),
    hasTvSkipGaps: () => typeof window.__dxbi?.veraTvSkipGaps === "function",
    tvSkipGaps: (hash, videoId) => window.__dxbi?.veraTvSkipGaps?.(hash, videoId),
    cachedLanguage: (id, type) => {
      const dx = window.__dxbi;
      return dx && typeof dx.veraCachedLanguage === "function" ? dx.veraCachedLanguage(id, type) : undefined;
    },
    lookupLanguage: (id, type, timeout) => window.__dxbi?.veraLookupLanguage?.(id, type, timeout),
    titleCountry: (type, id, timeout) => window.__dxbi?.veraTitleCountry?.(type, id, timeout),
    tv2Finding: (active, opts) => {
      if (opts === undefined) window.__dxbi?.veraTv2Finding?.(active);
      else window.__dxbi?.veraTv2Finding?.(active, opts);
    },
    logAccount: () => log()?.account?.() || "",
    logAccountOrEmpty: () => log()?.account?.() ?? "",
    logEnabled: () => !!log()?.enabled?.(),
    logAttemptId: () => log()?.attemptId?.() || "",
    logAdd: (kind, code, details) => log()?.add?.(kind, code, details),
    logLibraryState: (item, watched) => log()?.libraryState?.(item, watched),
  };

  const engine = {
    present: () => !!eng(),
    repush: (fields) => eng()?.veraRepush?.(fields),
    hasViewOf: () => typeof eng()?.veraViewOf === "function",
    viewOf: (field, state) => eng()?.veraViewOf?.(field, state),
    verdict: (type, id) => eng()?.veraVerdict?.(type, id),
    hasAfterPlaying: () => typeof eng()?.afterPlaying === "function",
    afterPlaying: (videoId, finished, title) => eng()?.afterPlaying?.(videoId, finished, title),
    hasPickFailed: () => typeof eng()?.veraPickFailed === "function",
    pickFailed: (videoId) => eng()?.veraPickFailed?.(videoId),
    hasResumeFailed: () => typeof eng()?.veraResumeFailed === "function",
    resumeFailed: (info) => eng()?.veraResumeFailed?.(info),
  };

  return {
    viewer,
    resume,
    streams,
    nextUp,
    party,
    diagnostics,
    engine,
  };
}
  /* VERA:MODULE vera/bridge/playback/media-intercept.js */
// DOM/WebView media interception for #/player/ routes.
// Prevents WebView from fetching or playing media under the native player without throwing or firing error events.

function installMediaInterception({
  win = globalThis,
  doc = win?.document,
  loc = win?.location,
} = {}) {
  const onPlayerRoute = () => /^#\/player\//.test(loc?.hash || "");
  const MediaEl = win?.HTMLMediaElement ?? (typeof HTMLMediaElement !== "undefined" ? HTMLMediaElement : undefined);
  const SourceEl = win?.HTMLSourceElement ?? (typeof HTMLSourceElement !== "undefined" ? HTMLSourceElement : undefined);
  const DomEl = win?.Element ?? (typeof Element !== "undefined" ? Element : undefined);

  const realPlay = MediaEl && MediaEl.prototype ? MediaEl.prototype.play : null;
  const realLoad = MediaEl && MediaEl.prototype ? MediaEl.prototype.load : null;

  if (MediaEl && MediaEl.prototype) {
    const mediaSrcDesc = Object.getOwnPropertyDescriptor(MediaEl.prototype, "src");
    if (mediaSrcDesc && mediaSrcDesc.set && mediaSrcDesc.configurable !== false) {
      Object.defineProperty(MediaEl.prototype, "src", {
        configurable: true,
        enumerable: mediaSrcDesc.enumerable,
        get() { return mediaSrcDesc.get ? mediaSrcDesc.get.call(this) : ""; },
        set(value) {
          if (onPlayerRoute()) {
            this.preload = "none";
            this.muted = true;
            return;
          }
          mediaSrcDesc.set.call(this, value);
        },
      });
    }
    if (realLoad) {
      MediaEl.prototype.load = function () {
        if (onPlayerRoute()) {
          this.preload = "none";
          this.muted = true;
          return;
        }
        return realLoad.apply(this, arguments);
      };
    }
    if (realPlay) {
      MediaEl.prototype.play = function () {
        if (onPlayerRoute()) {
          this.preload = "none";
          this.muted = true;
          try { this.pause(); } catch (_) { /* not ready */ }
          return Promise.resolve();
        }
        return realPlay.apply(this, arguments);
      };
    }
  }

  if (SourceEl && SourceEl.prototype) {
    const sourceSrcDesc = Object.getOwnPropertyDescriptor(SourceEl.prototype, "src");
    if (sourceSrcDesc && sourceSrcDesc.set && sourceSrcDesc.configurable !== false) {
      Object.defineProperty(SourceEl.prototype, "src", {
        configurable: true,
        enumerable: sourceSrcDesc.enumerable,
        get() { return sourceSrcDesc.get ? sourceSrcDesc.get.call(this) : ""; },
        set(value) {
          if (onPlayerRoute()) {
            const parent = this.parentElement;
            if (MediaEl && parent instanceof MediaEl) {
              parent.preload = "none";
              parent.muted = true;
            }
            return;
          }
          sourceSrcDesc.set.call(this, value);
        },
      });
    }
  }

  if (DomEl && DomEl.prototype && DomEl.prototype.setAttribute) {
    const realSetAttribute = DomEl.prototype.setAttribute;
    DomEl.prototype.setAttribute = function (name, value) {
      if (onPlayerRoute() && typeof name === "string" && name.toLowerCase() === "src") {
        const isMedia = MediaEl && this instanceof MediaEl;
        const isSource = SourceEl && this instanceof SourceEl;
        if (isMedia) {
          this.preload = "none";
          this.muted = true;
          return;
        }
        if (isSource) {
          const parent = this.parentElement;
          if (MediaEl && parent instanceof MediaEl) {
            parent.preload = "none";
            parent.muted = true;
          }
          return;
        }
      }
      return realSetAttribute.apply(this, arguments);
    };
  }

  function silenceWebPlayer() {
    if (!doc || typeof doc.querySelectorAll !== "function") return;
    doc.querySelectorAll('[class*="player-container"] video').forEach((v) => {
      v.preload = "none";
      v.muted = true;
      try { if (!v.paused) v.pause(); } catch (_) { /* not ready */ }
      try { v.removeAttribute("src"); } catch (_) { /* ignore */ }
      try { v.querySelectorAll("source").forEach((s) => s.remove()); } catch (_) { /* ignore */ }
      try { if (realLoad) realLoad.call(v); } catch (_) { /* not ready */ }
    });
  }

  return { onPlayerRoute, silenceWebPlayer };
}
  /* VERA:MODULE vera/playback/subtitle-start.js */
// "Subtitles when a video starts": what the setting means for the video that plays (proved in
// vera/proofs/SubtitleAutoSpec.lean, "The setting and the audio that plays"). Shared by Vera's page, the player
// bridge and the desktop's player; the Android and iOS players have the same rule in VeraSubtitleStart.

function subtitleLabel(lang) {
  // OpenSubtitles' own code, which Intl doesn't recognize.
  if (/^pob$/i.test(lang || "")) return "Portuguese (Brazil)";
  try { return new Intl.DisplayNames(["en"], { type: "language" }).of(lang) || lang; } catch (_) { return lang; }
}

function sameLanguage(a, b) {
  if (!a || !b) return false;
  const norm = (x) => { x = String(x).toLowerCase(); return /^(pob|pb|pt-br)$/.test(x) ? "por" : x; };
  a = norm(a); b = norm(b);
  return a === b || subtitleLabel(a).toLowerCase() === subtitleLabel(b).toLowerCase();
}

// The spoken language behind a track's tag, without its region: "en-US" and "eng" are both English. "" for a tag
// that doesn't name one (undetermined, several, none).
function veraSpokenLanguage(tag) {
  const base = String(tag || "").trim().toLowerCase().split(/[-_]/)[0];
  if (!/^[a-z]{2,3}$/.test(base) || /^(und|mul|mis|zxx|xx|q[a-t][a-z])$/.test(base)) return "";
  if (base === "pob" || base === "pb") return "por";
  if (/^(nb|nob|nn|nno|nor)$/.test(base)) return "no";
  if (base === "cn") return "yue"; // TMDB's own code for Cantonese
  return base;
}

// The audio that plays, next to the viewer's subtitle language: "mine", "foreign" or "unknown". A track that doesn't
// say its language counts as the language the title was made in, when that's known.
function veraAudioKind(subtitleLanguage, trackLanguage, originalLanguage = "") {
  const mine = veraSpokenLanguage(subtitleLanguage);
  const audio = veraSpokenLanguage(trackLanguage) || veraSpokenLanguage(originalLanguage);
  if (!mine || !audio) return "unknown";
  return sameLanguage(mine, audio) ? "mine" : "foreign";
}

// What the setting asks for in this audio: subtitles, none, or neither (the video's own choice stays: no subtitle
// language is set).
function veraSubtitlesFor(mode, subtitleLanguage, audioKind) {
  if (mode === "off") return "off";
  if (!subtitleLanguage) return "";
  return mode === "always" || audioKind === "foreign" ? "on" : "off";
}

// The setting as the native players take it with a video. "always" names the language every video starts in; for
// "foreign" the player decides, once it knows which audio plays. profile: Stremio's own settings.
function veraSubtitleStartOf(mode, profile) {
  const language = (profile && profile.subtitlesLanguage) || "";
  const start = mode === "always" ? language : "";
  const foreign = mode === "foreign" && !!language;
  return {
    subtitleLanguage: start,
    subtitleLanguage2: start || foreign ? (profile && profile.secondarySubtitlesLanguage) || "" : "",
    subtitleMenuLanguage: language,
    subtitlesStartOff: mode === "off",
    subtitlesForeign: foreign,
  };
}

// Which of a download's subtitle files starts on its own (languages: theirs, in order), or -1
function veraSavedStartIndex(start, languages) {
  const first = languages.findIndex((lang) => sameLanguage(lang, start.subtitleLanguage));
  return first >= 0 || !start.subtitleLanguage ? first : languages.findIndex((lang) => sameLanguage(lang, start.subtitleLanguage2));
}

// Signs, songs and foreign lines only, not the dialogue ("Signs & Songs", "English (Forced)"), as in VeraSubtitles.isSigns.
function veraSignsOnly(label) {
  return /\b(signs?|songs?|forced)\b|\bs\s*&\s*s\b/i.test(label || "") && !/\b(full|dialog(ue)?s?)\b/i.test(label || "");
}

// The desktop, where Stremio picks a subtitle itself: "hide" its pick, "show" the one hidden before, or "" to leave
// things as they are. shown: the subtitle on now ({ lang, label }), or null. Signs in the viewer's language stay
// under audio in their language, and any subtitle in it under audio nobody can name (SubtitleAutoSpec unknown_audio).
function veraStremioPick(mode, subtitleLanguage, audioKind, shown, hidden) {
  const want = veraSubtitlesFor(mode, subtitleLanguage, audioKind);
  if (want === "on") return !shown && hidden ? "show" : "";
  if (want !== "off" || !shown) return "";
  const stays = mode === "foreign" && (audioKind === "unknown" || (audioKind === "mine" && veraSignsOnly(shown.label)))
    && veraAudioKind(subtitleLanguage, shown.lang) === "mine";
  return stays ? "" : "hide";
}

// The language a title was made in, from its countries as Cinemeta writes them ("Japan", "United Kingdom, United
// States"). "" when a country speaks several, or the countries don't agree. Japan or Korea first decides on its own:
// that's also how Vera picks a title's own audio.
const VERA_COUNTRY_LANGUAGES = {
  japan: "ja", "south korea": "ko", korea: "ko", "north korea": "ko",
  "united states": "en", "united states of america": "en", usa: "en", "united kingdom": "en", uk: "en",
  australia: "en", ireland: "en", "new zealand": "en",
  france: "fr", germany: "de", "west germany": "de", austria: "de", italy: "it",
  spain: "es", mexico: "es", argentina: "es", colombia: "es", chile: "es", peru: "es", venezuela: "es", uruguay: "es",
  brazil: "pt", portugal: "pt", china: "zh", taiwan: "zh", russia: "ru", poland: "pl", sweden: "sv", norway: "no",
  denmark: "da", finland: "fi", iceland: "is", netherlands: "nl", greece: "el", hungary: "hu", romania: "ro",
  "czech republic": "cs", czechia: "cs", turkey: "tr", "türkiye": "tr", iran: "fa", israel: "he",
  thailand: "th", vietnam: "vi", indonesia: "id",
};

function veraCountryLanguage(country) {
  const languages = String(country || "").split(",").map((part) => part.trim().toLowerCase()).filter(Boolean)
    .map((name) => VERA_COUNTRY_LANGUAGES[name] || "");
  const first = languages[0] || "";
  return first === "ja" || first === "ko" || languages.every((language) => language === first) ? first : "";
}

// The language a title was made in: TMDB's answer, else its country's, else Japanese for an anime catalog's id.
function veraMadeIn(tmdbLanguage, country, id, type) {
  return veraSpokenLanguage(tmdbLanguage) || veraCountryLanguage(country)
    || (/^(kitsu|mal|anilist|anidb):/.test(String(id || "")) || type === "anime" ? "ja" : "");
}
  /* VERA:MODULE vera/bridge/playback/subtitles.js */
// Subtitle language normalization, bounded addon wait, and per-language selection for native playback.

function createSubtitleHelper({
  core,
  api,
  playerState,
  loc,
  win = globalThis,
} = {}) {
  async function profileSettings() {
    try {
      const ctx = await core().getState("ctx");
      return (ctx && ctx.profile && ctx.profile.settings) || {};
    } catch (_) {
      return {};
    }
  }

  // "Subtitles when a video starts": "off", "always", or "foreign" (only when the audio isn't in the viewer's
  // language, the default).
  function subtitlesMode() {
    const mode = api.diagnostics.settings()?.veraSubtitlesStart;
    return mode === "off" || mode === "always" ? mode : "foreign";
  }

  // The language every video starts with subtitles in: only for "always". For "foreign" the player decides, once it
  // knows which audio plays.
  async function startSubtitleLanguage(profile = null) {
    if (subtitlesMode() !== "always") return "";
    return ((profile || (await profileSettings())).subtitlesLanguage) || "";
  }

  async function subtitlesSoon(state, language, hash, ms) {
    if (!language) return state;
    const subs = (s) => (s && s.subtitles || []).filter((x) => x && x.url);
    const has = (s) => subs(s).some((x) => sameLanguage(x.lang, language));
    if (has(state)) return state;
    const cap = Math.min(ms || 800, 800);
    const until = Date.now() + cap;
    const subscribe = win && typeof win.__veraOnCoreEvent === "function" ? win.__veraOnCoreEvent : null;
    let off = null;
    let wake = null;
    let dirty = false;
    try {
      if (subscribe) {
        try {
          off = subscribe((ev) => {
            if (ev && ev.name === "NewState" && (!Array.isArray(ev.args) || ev.args.includes("player"))) {
              dirty = true;
              if (wake) {
                const w = wake;
                wake = null;
                w();
              }
            }
          });
        } catch (_) {}
      }
      const wait = (waitMs) => {
        if (dirty) { dirty = false; return Promise.resolve(); }
        return new Promise((resolve) => {
          let done = false;
          let t = null;
          const finish = () => {
            if (done) return;
            done = true;
            if (t !== null && typeof clearTimeout === "function") clearTimeout(t);
            if (wake === finish) wake = null;
            resolve();
          };
          wake = finish;
          if (typeof setTimeout === "function") t = setTimeout(finish, waitMs);
          else finish();
        });
      };
      for (let ticks = 0; ticks < 60 && Date.now() < until && loc.hash === hash; ticks++) {
        dirty = false;
        const next = await playerState(until);
        if (loc.hash !== hash) break;
        if (next) state = next;
        if (has(state)) break;
        const left = until - Date.now();
        if (left <= 0) break;
        await wait(Math.min(250, left));
      }
    } finally {
      if (off) { try { off(); } catch (_) {} }
    }
    return state;
  }

  // Keep up to 3 in start/second/English and 2 in every other language (capped at 120),
  // marking the first match in start language (or second language fallback) to auto-enable.
  async function pickSubtitles(list, language, veraSecond, count = {}, profile = null) {
    const preferred = language || (profile || (await profileSettings())).subtitlesLanguage || "";
    const rank = (lang) => (sameLanguage(lang, preferred) ? 0 : (veraSecond && sameLanguage(lang, veraSecond)) || /^(eng|en)$/.test(lang) ? 1 : 2);
    const out = [];
    let started = false;
    for (const sub of list.filter((x) => x && x.url).sort((a, b) => rank(a.lang || "") - rank(b.lang || ""))) {
      const lang = sub.lang || "";
      if ((count[lang] || 0) >= (rank(lang) < 2 ? 3 : 2)) continue;
      count[lang] = (count[lang] || 0) + 1;
      const pick = { url: sub.url, lang, label: subtitleLabel(lang) + (count[lang] > 1 ? ` ${count[lang]}` : ""), source: sub.source || "addon" };
      if (language && !started && sameLanguage(lang, language)) pick.start = started = true;
      out.push(pick);
      if (out.length >= 120) break;
    }
    if (language && !started && veraSecond) {
      const second = out.find((x) => sameLanguage(x.lang, veraSecond));
      if (second) second.start = true;
    }
    return out;
  }

  return {
    subtitleLabel,
    sameLanguage,
    profileSettings,
    startSubtitleLanguage,
    subtitlesMode,
    subtitlesSoon,
    pickSubtitles,
  };
}
  /* VERA:MODULE vera/bridge/playback/stream-resolve.js */
// Stream link decoding, transport classification, Core player wait, streaming server probes, and URL resolution.

async function linkedStream(hash) {
  try {
    const encoded = hash.split("?")[0].split("/")[2];
    const bytes = Uint8Array.from(atob(decodeURIComponent(encoded)), (ch) => ch.charCodeAt(0));
    return JSON.parse(await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate"))).text());
  } catch (_) {
    return null;
  }
}

function selectsLinkedStream(selected, linked) {
  if (!linked) return true;
  if (!selected) return false;
  const normal = (key, value) => {
    if (key === "infoHash") return value.toLowerCase();
    if (key === "url") {
      try { return new URL(value).href; } catch (_) { /* compare opaque URLs as supplied */ }
    }
    return value;
  };
  const sameSource = ["url", "infoHash", "fileIdx", "ytId", "externalUrl", "nzbUrl"].every((key) =>
    normal(key, String(selected[key] ?? "")) === normal(key, String(linked[key] ?? "")));
  if (!sameSource) return false;
  const headers = (stream, kind) => Object.entries(stream.behaviorHints?.proxyHeaders?.[kind] || {})
    .map(([key, value]) => [key.toLowerCase(), value]).sort(([a], [b]) => a.localeCompare(b));
  return ["request", "response"].every((kind) => JSON.stringify(headers(selected, kind)) === JSON.stringify(headers(linked, kind))) &&
    ["rarUrls", "zipUrls", "7zipUrls", "tgzUrls", "tarUrls", "nzbUrls", "fileMustInclude"].every((key) =>
      JSON.stringify(selected[key] || []) === JSON.stringify(linked[key] || []));
}

function selectsLinkedTitle(selected, [type, metaId, videoId]) {
  const meta = selected?.metaRequest?.path;
  const video = selected?.streamRequest?.path;
  return (!meta || ((!type || meta.type === type) && (!metaId || meta.id === metaId))) &&
    (!video || !videoId || video.id === videoId);
}

// Stream transport classification helpers (P4-1 / P6-4b)
const isArchiveOrNzb = (s) => !!(s && (
  (Array.isArray(s.rarUrls) && s.rarUrls.length > 0) ||
  (Array.isArray(s.zipUrls) && s.zipUrls.length > 0) ||
  (Array.isArray(s["7zipUrls"]) && s["7zipUrls"].length > 0) ||
  (Array.isArray(s.tgzUrls) && s.tgzUrls.length > 0) ||
  (Array.isArray(s.tarUrls) && s.tarUrls.length > 0) ||
  s.nzbUrl ||
  (Array.isArray(s.nzbUrls) && s.nzbUrls.length > 0)
));

const hasResponseProxyHeaders = (s) => {
  const r = s && s.behaviorHints && s.behaviorHints.proxyHeaders && s.behaviorHints.proxyHeaders.response;
  return !!(r && typeof r === "object" && Object.keys(r).length > 0);
};

const isDirectHttp = (u) => typeof u === "string" && /^https?:\/\//i.test(u);
const isFtp = (u) => typeof u === "string" && /^ftps?:\/\//i.test(u);
const isMagnet = (u) => typeof u === "string" && /^magnet:/i.test(u);
const isTorrent = (s) => !!(s?.infoHash && (!s.url || isMagnet(s.url)));
const requiresServer = (s) => !!(s && (isFtp(s.url) || isArchiveOrNzb(s)));
const wantsServer = (s) => isTorrent(s) || hasResponseProxyHeaders(s) || requiresServer(s);

function createCoreWaiter(modelName, win = globalThis) {
  const subscribe = win && typeof win.__veraOnCoreEvent === "function" ? win.__veraOnCoreEvent : null;
  let wake = null;
  let dirty = false;
  let off = null;
  if (subscribe) {
    try {
      off = subscribe((ev) => {
        if (ev && ev.name === "NewState" && (!Array.isArray(ev.args) || ev.args.includes(modelName))) {
          dirty = true;
          if (wake) {
            const w = wake;
            wake = null;
            w();
          }
        }
      });
    } catch (_) {}
  }
  return {
    resetDirty: () => { dirty = false; },
    isDirty: () => dirty,
    wait(maxMs) {
      if (dirty) { dirty = false; return Promise.resolve(); }
      return new Promise((resolve) => {
        let done = false;
        let t = null;
        const finish = () => {
          if (done) return;
          done = true;
          if (t !== null && typeof clearTimeout === "function") clearTimeout(t);
          if (wake === finish) wake = null;
          resolve();
        };
        wake = finish;
        if (typeof setTimeout === "function") t = setTimeout(finish, maxMs);
        else finish();
      });
    },
    stop() {
      wake = null;
      if (off) { try { off(); } catch (_) {} }
    },
  };
}

function createStreamResolver({
  core,
  bridge,
  native,
  api,
  session,
  readSettings,
  dialog,
  toast,
  findServer,
  dismissTorrentPrompt,
  silenceWebPlayer,
  stopPartyPoll,
  mayStart = async () => true,
  profileSettings,
  playerState,
  pluginName,
  isPhone,
  loc,
  hist,
  win = globalThis,
} = {}) {
  let playHereOnce = null;

  async function streamingServerUp({ reload = false } = {}) {
    if (bridge.serverUp) {
      const url = (await profileSettings()).streamingServerUrl;
      try { return !!url && !!(await native.serverUp(url)); } catch (_) { return false; }
    }
    try {
      const c = core();
      if (!c.getState) return false;
      const deadline = Date.now() + 2500;
      const TIMEOUT = Symbol("timeout");
      const timed = (promise) => {
        const left = deadline - Date.now();
        if (left <= 0) return Promise.resolve(TIMEOUT);
        return new Promise((resolve, reject) => {
          let done = false;
          const t = typeof setTimeout === "function" ? setTimeout(() => {
            if (done) return;
            done = true;
            resolve(TIMEOUT);
          }, left) : null;
          Promise.resolve(promise).then(
            (v) => { if (!done) { done = true; if (t && typeof clearTimeout === "function") clearTimeout(t); resolve(v); } },
            (e) => { if (!done) { done = true; if (t && typeof clearTimeout === "function") clearTimeout(t); reject(e); } },
          );
        });
      };
      let s = await timed(c.getState("streaming_server"));
      if (s === TIMEOUT) return false;
      const initialType = s && s.settings && s.settings.type;
      if (initialType === "Ready") return true;
      // P6-4b: Core never auto-retries a startup Err; dispatch StreamingServer / Reload (or join Loading)
      // under one bounded 2.5 s deadline on non-iOS.
      const canWait = reload && !(win && win.__dxbiIos) &&
        (initialType === "Loading" || (initialType === "Err" && typeof c.dispatch === "function"));
      if (canWait) {
        const sub = win && typeof win.__veraOnCoreEvent === "function" ? win.__veraOnCoreEvent : null;
        let off = null;
        let dirty = false;
        let sawUpdate = initialType === "Loading";
        let wake = null;
        try {
          if (sub) {
            off = sub((ev) => {
              if (ev && ev.name === "NewState" && Array.isArray(ev.args) && ev.args.includes("streaming_server")) {
                dirty = true;
                sawUpdate = true;
                if (wake) {
                  const w = wake;
                  wake = null;
                  w();
                }
              }
            });
          }
          if (initialType === "Err") {
            const dispatched = await timed(c.dispatch({ action: "StreamingServer", args: { action: "Reload" } }));
            if (dispatched === TIMEOUT) return false;
          }
          for (let i = 0; i < 20; i++) {
            dirty = false;
            const next = await timed(c.getState("streaming_server"));
            if (next === TIMEOUT) return false;
            s = next;
            const type = s && s.settings && s.settings.type;
            if (type === "Ready") return true;
            if (type === "Loading") sawUpdate = true;
            if (type && type !== "Loading" && sawUpdate) return false;
            const left = deadline - Date.now();
            if (left <= 0) break;
            if (!dirty) {
              await new Promise((resolve) => {
                let done = false;
                let t = null;
                const finish = () => {
                  if (done) return;
                  done = true;
                  if (t && typeof clearTimeout === "function") clearTimeout(t);
                  if (wake === finish) wake = null;
                  resolve();
                };
                wake = finish;
                if (typeof setTimeout === "function") t = setTimeout(finish, Math.min(250, left));
                else finish();
              });
            }
          }
          const finalState = await timed(c.getState("streaming_server"));
          return finalState !== TIMEOUT && !!(finalState && finalState.settings && finalState.settings.type === "Ready");
        } finally {
          wake = null;
          if (off) { try { off(); } catch (_) {} }
        }
      }
      return false;
    } catch (_) {
      return false;
    }
  }

  const probeServer = async (s) => {
    if (await streamingServerUp()) return true;
    return !bridge.serverUp && (isTorrent(s) || requiresServer(s)) && streamingServerUp({ reload: true });
  };

  async function waitForPlayerReady(hash, linked, linkedTitle, current, pending) {
    let state = null;
    let serverUp = false;
    let serverUpPromise = null;
    const waiter = createCoreWaiter("player", win);
    const loopDeadline = Date.now() + 15000;
    let firstKnownAt = 0;
    try {
      for (let i = 0; i < 120 && Date.now() <= loopDeadline && loc.hash === hash; i++) {
        waiter.resetDirty();
        const next = await playerState(loopDeadline);
        if (!current()) return null;
        if (!next && Date.now() >= loopDeadline) break;
        state = next;
        const stream = state && state.selected && state.selected.stream;
        const sameStream = selectsLinkedStream(stream, linked);
        const sameTitle = selectsLinkedTitle(state?.selected, linkedTitle);
        const veraSelId = state?.selected?.streamRequest?.path?.id || state?.selected?.streamPath?.id;
        if (sameTitle && veraSelId) pending.veraVideoId = String(veraSelId);
        if (sameTitle && sameStream && stream?.ytId) break;
        if (sameTitle && sameStream && wantsServer(stream) && !serverUpPromise) {
          serverUpPromise = probeServer(stream).catch(() => false);
        }
        const streamKnown = sameTitle && sameStream && stream && (stream.url || (state.stream && state.stream.type === "Ready") || stream.infoHash || stream.externalUrl || isArchiveOrNzb(stream));
        if (streamKnown) {
          if (!firstKnownAt) firstKnownAt = Date.now();
          const metaReady = state.metaItem && state.metaItem.type !== "Loading";
          if (serverUpPromise && wantsServer(stream)) serverUp = await serverUpPromise;
          const waitingForServer = serverUp && (isTorrent(stream) || requiresServer(stream)) && !(state.stream && /^(Ready|Err)$/.test(state.stream.type));
          const waitMs = Date.now() - firstKnownAt;
          if ((metaReady && state.libraryItem !== undefined && !waitingForServer) || waitMs >= (waitingForServer ? 10000 : 3000)) break;
        }
        const left = loopDeadline - Date.now();
        if (left <= 0) break;
        await waiter.wait(Math.min(250, left));
      }
    } finally {
      waiter.stop();
    }
    return { state, serverUp, serverUpPromise };
  }

  async function resolveStreamUrl(hash, state, stream, linked, linkedTitle, pending, current, serverProbe) {
    let { serverUp, serverUpPromise } = serverProbe;
    if (stream.ytId) {
      const youtube = () => native.openExternal(`https://www.youtube.com/watch?v=${encodeURIComponent(stream.ytId)}`);
      const meta = state.metaItem && state.metaItem.type === "Ready" ? state.metaItem.content : {};
      if (!(await mayStart(hash, pending, meta)) || !current()) return null;
      session.clearActive();
      api.diagnostics.tv2Finding(false);
      pending.endCover();
      // The embedded trailer may report failure long after this page has closed.
      const viewer = api.viewer.current();
      const onFail = async () => {
        if (viewer === api.viewer.current() && await mayStart(hash, pending, meta) && viewer === api.viewer.current()) youtube();
      };
      if (!api.diagnostics.openTrailer({ id: stream.ytId, start: 0, title: meta.name || "Trailer", logo: meta.logo, onFail })) {
        youtube();
      }
      hist?.back();
      return null;
    }
    silenceWebPlayer();

    let ready = state.stream && state.stream.type === "Ready" && state.stream.content;
    let readyUrl = ready && ready.url && !isMagnet(ready.url) ? ready.url : null;
    // P4-1: Core converts proxyHeaders/ftp/archive/nzb/torrent streams unconditionally even with no server running.
    // Direct http(s):// prefers stream.url unless serverUp && proxyHeaders.response; ftp(s)://, archives, and NZB
    // require serverUp === true; magnet: is never passed directly to ExoPlayer.
    let url = null;
    if (isDirectHttp(stream.url)) {
      if (hasResponseProxyHeaders(stream) && !serverUp && serverUpPromise) {
        serverUp = await serverUpPromise;
        if (!current()) return null;
      }
      url = (serverUp && hasResponseProxyHeaders(stream) && readyUrl) ? readyUrl : stream.url;
    } else if (isMagnet(stream.url)) {
      if (!stream.infoHash) {
        toast("Magnet links need a streaming server or a debrid stream.", 6000);
        return null;
      }
    } else if (requiresServer(stream)) {
      if (!serverUp) {
        serverUp = await (serverUpPromise || probeServer(stream).catch(() => false));
        if (!current()) return null;
      }
      if (serverUp && !readyUrl) {
        const refreshed = await playerState(Date.now() + 2500);
        if (!current()) return null;
        if (refreshed && selectsLinkedTitle(refreshed.selected, linkedTitle) && selectsLinkedStream(refreshed.selected?.stream, linked)) {
          state = refreshed;
          ready = state.stream && state.stream.type === "Ready" && state.stream.content;
          readyUrl = ready && ready.url && !isMagnet(ready.url) ? ready.url : null;
        }
      }
      if (!serverUp) {
        pending.transient = true;
        toast("This stream needs a streaming server: set one in Settings, or pick a direct or debrid stream.", 7000);
        return null;
      }
      if (!readyUrl) {
        pending.transient = true;
        pending.brief = true;
        toast("The streaming server is still getting this stream ready. Try again in a moment.", 7000);
        return null;
      }
      url = readyUrl;
    } else if (stream.url) {
      url = stream.url;
    } else if (readyUrl && serverUp) {
      url = readyUrl;
    }

    let torrent = false;
    if (!url && stream.infoHash && !serverUp) {
      serverUp = await (serverUpPromise || probeServer(stream).catch(() => false));
      if (!current()) return null;
      if (readyUrl && serverUp) url = readyUrl;
    }
    const server = bridge.serverUp && stream.infoHash ? (await profileSettings()).streamingServerUrl : "";
    if (!current()) return null;
    if (!url && server && serverUp) {
      const trackers = [...(stream.announce || []), ...(stream.sources || [])].filter((x) => /^tracker:/.test(x)).map((x) => `tr=${encodeURIComponent(x.replace(/^tracker:/, ""))}`);
      url = `${server.replace(/\/?$/, "/")}${encodeURIComponent(stream.infoHash)}/${Number.isInteger(stream.fileIdx) ? stream.fileIdx : -1}${trackers.length ? `?${trackers.join("&")}` : ""}`;
    }
    if (!url && stream.infoHash && pending.target === "Cast") {
      pending.transient = true;
      toast("Torrents need a streaming server to cast. Pick a debrid or direct stream.");
      return null;
    }
    if (!url && stream.infoHash && !bridge.torrentUrl) {
      session.clearActive();
      stopPartyPoll();
      api.diagnostics.tv2Finding(false);
      pending.endCover();
      if (loc.hash === hash) hist?.back();
      toast(server
        ? `Couldn't reach your streaming server (${server.replace(/^https?:\/\/|\/$/g, "")}). Check that Vera is running there, and that this iPhone is on the same network (or the same VPN, like Tailscale).`
        : "This is a torrent, and it needs a streaming server: set one in Settings, or pick a debrid stream.", 9000);
      return null;
    }
    if (!url && stream.infoHash) {
      const settingsId = pluginName.replace(/\.plugin\.js$/, "");
      let onTv = playHereOnce === hash || readSettings(settingsId).tvTorrents === true;
      playHereOnce = null;
      if (!onTv && isPhone) {
        pending.endCover();
        pending.dismissTorrent = () => dismissTorrentPrompt(pending);
        const choice = await native.askTorrent(pending);
        if (!current()) return null;
        if ((choice === 0 || choice === 1) && loc.hash === hash) {
          onTv = true;
          if (choice === 1) native.saveSetting(settingsId, "tvTorrents", "true");
        } else {
          session.clearActive();
          stopPartyPoll();
          api.diagnostics.tv2Finding(false);
          if (loc.hash === hash) hist?.back();
          if (choice === null) toast("This is a torrent, and it needs a streaming server. Pick a debrid stream, set a streaming server in Profile → Playback, or turn on Vera settings → Player → Play torrents on this phone.", 9000);
          return null;
        }
      }
      if (!onTv) {
        api.diagnostics.tv2Finding(false);
        pending.endCover();
        pending.dismissTorrent = () => dismissTorrentPrompt(pending);
        const choice = await dialog({
          owner: pending, current,
          title: "This stream needs a streaming server",
          message: "It's a torrent, and this TV has no streaming server. Use the one in Vera or Stremio on a computer on your network, or let this TV download it itself (it connects to other people sharing the file).\n\nDebrid streams play without either. To always play torrents on this TV: Vera settings → Play torrents on this TV.",
          buttons: ["Find one on my network", "Play it on this TV", "Cancel"],
        });
        if (!current()) return null;
        if (choice === 1) onTv = true;
        else {
          session.clearActive();
          stopPartyPoll();
          if (loc.hash === hash) hist?.back();
          if (choice === 0) findServer(() => { playHereOnce = hash; loc.hash = hash; });
          return null;
        }
      }
      const trackers = [...(stream.announce || []), ...(stream.sources || [])].filter((x) => /^tracker:/.test(x)).map((x) => x.replace(/^tracker:/, ""));
      const name = (stream.behaviorHints && stream.behaviorHints.filename) || "";
      url = native.torrentUrl(JSON.stringify({ infoHash: stream.infoHash, fileIdx: Number.isInteger(stream.fileIdx) ? stream.fileIdx : -1, trackers, name })) || null;
      torrent = !!url;
      if (!url) {
        session.clearActive();
        stopPartyPoll();
        api.diagnostics.tv2Finding(false);
        pending.endCover();
        hist?.back();
        toast("Couldn't start the torrent. Try another stream.", 5000);
        return null;
      }
    }
    if (!url && stream.externalUrl) {
      const inside = /^(?:stremio:\/\/\/?|#?\/?)((?:detail|discover|library|search|addons)\/.*)$/.exec(stream.externalUrl);
      const meta = state.metaItem && state.metaItem.type === "Ready" ? state.metaItem.content : {};
      if (!inside && (!(await mayStart(hash, pending, meta)) || !current())) return null;
      session.clearActive();
      stopPartyPoll();
      api.diagnostics.tv2Finding(false);
      pending.endCover();
      if (inside) loc.replace(`#/${inside[1]}`);
      else {
        native.openExternal(stream.externalUrl);
        hist?.back();
      }
      return null;
    }
    if (!url) {
      toast("That stream didn't load. Try again.");
      return null;
    }
    return { state, url, readyUrl, torrent };
  }

  return {
    streamingServerUp,
    probeServer,
    waitForPlayerReady,
    resolveStreamUrl,
  };
}
  /* VERA:MODULE vera/bridge/playback/payload.js */
// Playback payload construction, audio/accent enrichment, resume carry/restore, late skips/subtitles, and late next checks.
// Stream summary for problem logs: never includes host/URL.
function describeStream(stream, url, torrent, headers) {
  const name = String((stream.behaviorHints && stream.behaviorHints.filename) || (url || "").split("?")[0].split("/").pop() || "");
  const ext = (name.match(/\.(mkv|mp4|m4v|avi|webm|ts|m3u8|mpd|mov)$/i) || [])[1] || "?";
  let host = "?";
  try { host = new URL(url).host; } catch (_) { /* no address yet */ }
  const tags = [
    torrent ? "torrent" : /^(127\.0\.0\.1|localhost)/.test(host) ? "local" : "http",
    `file .${ext.toLowerCase()}`,
    Object.keys(headers || {}).length ? `headers ${Object.keys(headers).join("/")}` : "",
    stream.behaviorHints && stream.behaviorHints.notWebReady ? "notWebReady" : "",
    /\b(hevc|x265|h\.?265)\b/i.test(`${stream.title || ""} ${stream.name || ""} ${name}`) ? "hevc" : "",
    /\b(dv|dovi|dolby.?vision)\b/i.test(`${stream.title || ""} ${stream.name || ""} ${name}`) ? "dv" : "",
    /\b(dts|truehd|atmos)\b/i.test(`${stream.title || ""} ${stream.name || ""} ${name}`) ? "dts/truehd" : "",
  ];
  return tags.filter(Boolean).join(", ");
}

const nextTitle = (v) => `${v.season != null ? `S${v.season} · ` : ""}E${v.episode}${v.title || v.name ? ` · ${v.title || v.name}` : ""}`;

function nextLink(state) {
  const links = state && state.nextVideo && state.nextVideo.deepLinks;
  return links && (links.player || links.metaDetailsStreams);
}

function isAiredNext(v) {
  if (!v || !v.id || v.upcoming) return false;
  if (!v.released) return true;
  const ts = Date.parse(v.released);
  return Number.isNaN(ts) || ts <= Date.now();
}

function nextRouteType(target, state) {
  if (target && target.metaType) return String(target.metaType);
  const fromState = state && ((state.metaItem && state.metaItem.content && state.metaItem.content.type) ||
    (state.selected && state.selected.metaRequest && state.selected.metaRequest.path && state.selected.metaRequest.path.type));
  if (fromState) return String(fromState);
  const parts = String((target && target.hash) || "").split("?")[0].split("/");
  if (parts[1] === "player" && parts[5]) {
    try { return decodeURIComponent(parts[5]); } catch (_) { return parts[5]; }
  }
  return "";
}

function createPayloadHelper({
  api,
  native,
  session,
  playerState,
  pickSubtitles,
  isPhone,
  mirrorsEnabled = false,
  loc,
  doc,
  nav,
  win = globalThis,
} = {}) {
  const veraOriginal = new Map();
  const lateNextPolling = new WeakSet();
  const lateNextInFlight = new WeakSet();

  async function accentFor(meta) {
    if (isPhone) return api.viewer.phoneAccent();
    const pendingColour = api.diagnostics.titleColourOf(meta.background || meta.poster);
    const colour = pendingColour
      ? await Promise.race([pendingColour, new Promise((r) => setTimeout(r, 900))]).catch(() => "")
      : "";
    return colour || (typeof getComputedStyle === "function" && doc ? getComputedStyle(doc.documentElement).getPropertyValue("--dx-accent").trim() : "");
  }

  // The language the title was made in ("" when nobody knows): TMDB's, else its country's. Asked once per title, and
  // both at the same time. When TMDB didn't answer in time, this Play goes by the country and the next one asks again;
  // so it does when nobody knows and the country didn't come either (null; "" is a title without one, and is kept).
  function veraOriginalLanguage(meta, state) {
    const path = state && state.selected && state.selected.metaRequest && state.selected.metaRequest.path;
    const id = String((path && path.id) || meta.id || "");
    const type = (path && path.type) || meta.type;
    const key = `${type}:${id}`;
    if (veraOriginal.has(key)) return veraOriginal.get(key);
    const timeout = typeof __VERA_TARGET__ !== "undefined" && __VERA_TARGET__ === "mobile" ? 450 : 900;
    const asked = (async () => {
      const cached = api.diagnostics.cachedLanguage(id, type);
      const language = cached !== undefined ? Promise.resolve(cached)
        : Promise.resolve(api.diagnostics.lookupLanguage(id, type, timeout)).catch(() => undefined);
      const country = meta.country ? Promise.resolve(meta.country)
        : Promise.resolve(api.diagnostics.titleCountry(type, id, timeout)).catch(() => null);
      const tmdb = await language;
      if (tmdb) return tmdb;
      const from = await country;
      const made = veraMadeIn("", from, id, meta.type || type);
      if (tmdb === undefined || (!made && from == null)) veraOriginal.delete(key);
      return made;
    })();
    veraOriginal.set(key, asked);
    asked.catch(() => veraOriginal.delete(key));
    return asked;
  }

  // Japanese and Korean titles start in their own audio language first unless veraOriginalAudio is off.
  async function veraAudio(meta, state, profile) {
    const settings = api.diagnostics.settings();
    const mine = profile.audioLanguage || "";
    const plain = { audioLanguage: mine, audioLanguage2: profile.secondaryAudioLanguage || "" };
    if (settings && settings.veraOriginalAudio === false) return plain;
    const original = await veraOriginalLanguage(meta, state);
    const own = original === "ja" ? "jpn" : original === "ko" ? "kor" : "";
    if (!own) return plain;
    return { audioLanguage: own, audioLanguage2: mine && mine !== own ? mine : profile.secondaryAudioLanguage || "" };
  }

  function veraCarryResume(r) {
    if (!r || typeof r !== "object") return null;
    const accountId = api.viewer.resumeAccount();
    return { link: r.link, type: r.type || "", id: r.id || "", videoId: r.videoId || "", viewer: r.viewer || "", accountId };
  }

  function veraRestoreResume(h, info) {
    const r = h && h.veraResumeCarried;
    if (h) h.veraResumeCarried = null;
    if (!r || typeof r !== "object" || !r.link || r.link !== h.hash || !r.viewer) return null;
    if (r.viewer !== (h.viewer || "") || r.viewer !== api.viewer.current()) return null;
    const account = api.viewer.resumeAccountStrict();
    if (account === null || account !== String(r.accountId || "")) return null;
    const videoId = r.videoId || (info && info.videoId) || h.videoId || "";
    const playbackId = (info && info.playbackId) || h.playbackId;
    api.resume.playing(videoId, h.hash, { playbackId, viewer: r.viewer });
    return { link: r.link, type: r.type, id: r.id, videoId, viewer: r.viewer, nextToken: 0 };
  }

  async function buildPlaybackPayload({
    hash,
    pending,
    state,
    stream,
    url,
    readyUrl,
    torrent,
    meta,
    videoId,
    episode,
    startZero,
    veraStart,
    resumeMs,
    headers,
    profile,
    subtitleLanguage,
    veraSubtitleLanguage2,
    veraSubtitleMenuLanguage = "",
    veraSubtitlesStartOff = false,
    veraSubtitlesForeign = false,
    veraOriginalSoon = null,
    subtitles,
    skips,
    accentSoon,
    veraAudioSoon,
    metaPath,
    skipType,
  }) {
    const switched = pending.switched;
    const fromZero = startZero || !!switched?.fromZero;
    const settings = api.diagnostics.settings();
    const veraResolvedRaw = !torrent && !stream.infoHash ? api.streams.resolvedUrl(url) : "";
    const veraStreamMime = !torrent && !stream.infoHash ? api.streams.streamMime(url) : "";
    let veraResolvedOk = !!veraResolvedRaw;
    if (veraResolvedOk && Object.keys(headers).length) {
      try { veraResolvedOk = new URL(url).origin === new URL(veraResolvedRaw).origin; } catch (_) { veraResolvedOk = false; }
    }
    const pInfo = api.party.info();
    const guestInParty = !!(pInfo && !pInfo.host);
    const savedNext = api.nextUp.savedNext(hash);
    const online = !nav || nav.onLine !== false;
    const credits = (skips || []).find((s) => s && s.type === "credits");
    // (P0-A HIGH 1: what a download of this stream keeps about itself; the iPhone saves this payload as it is. Only
    // the player's own ready details of this title count: anything else is "legacy", checked when connected)
    const titleMeta = state && state.metaItem && state.metaItem.type === "Ready" && meta &&
      (!metaPath || !metaPath.id || !meta.id || meta.id === metaPath.id) ? meta : null;
    const veraAdult = titleMeta && typeof api.streams.adultStored === "function" ? api.streams.adultStored(stream, titleMeta, videoId) : "legacy";
    // (Vera: what the phone's player can offer on a slow connection; the loading screen's switch starts with more loaded)
    // (the cast screen's Quality rows: a video can go to a TV at any time, so the phone always gets both)
    const veraTvQualities = isPhone && !torrent ? api.streams.tvChoices?.(videoId, hash) || [] : [];
    const veraLighter = isPhone && !torrent ? api.streams.lighter?.(videoId, hash) || [] : [];
    const playback = {
      playbackId: Date.now().toString(36) + ":" + Math.random().toString(36).slice(2),
      nextToken: pending.nextToken || 0,
      ...(pending.target ? { veraTarget: pending.target } : {}),
      ...(pending.veraCastAuto === true ? { veraCastAuto: true } : {}),
      // (REV 229: what its sound says it is, veraSoundOf: a cast device can't play every kind)
      veraSound: typeof api.streams.soundOfLabel === "function"
        ? api.streams.soundOfLabel([stream.name, stream.description || stream.title, stream.behaviorHints?.filename].filter(Boolean).join("\n")) : "",
      ...(pending.savedReplay ? { veraSavedReplay: pending.savedReplay } : {}),
      party: !!pInfo,
      partyHost: !!(pInfo && pInfo.host),
      hash,
      videoId,
      skips,
      torrent,
      autoSkip: (settings && settings.autoSkip) || "off",
      skipCredits: !!(settings && settings.veraSkipCredits === true),
      clock: !settings || settings.playerClock !== false,
      accent: await (accentSoon || accentFor(meta)),
      next: guestInParty ? null
        : savedNext && savedNext.link ? { title: savedNext.title || "Next episode", thumbnail: "" }
        : savedNext && !online ? null
        : nextLink(state) && !state.nextVideo.upcoming && (!state.nextVideo.released || Date.parse(state.nextVideo.released) <= Date.now())
          ? { title: nextTitle(state.nextVideo), thumbnail: state.nextVideo.thumbnail || "" } : null,
      upNext: api.nextUp.delay(),
      nextCardMs: ((v) => (v === "0" || v === 0 ? 0 : (Number(v) || 50) * 1000))(settings && settings.veraUpNextCard),
      veraMatchRate: !!(settings && settings.veraMatchRate === true),
      ...(await veraAudioSoon),
      viewer: pending.viewer,
      veraTitle: (metaPath && metaPath.id) || "",
      metaType: skipType || "",
      qualities: api.streams.choices(videoId, hash),
      ...(veraTvQualities.length ? { veraTvQualities } : {}),
      ...(veraLighter.length ? { veraLighter } : {}),
      ...(switched?.slowStart ? { veraSlowStart: true } : {}),
      ...(switched?.sourceTries > 0 ? { veraSourceTries: switched.sourceTries } : {}),
      veraNext: switched?.retry?.veraNext ?? api.streams.order(videoId),
      ...(typeof pending.manual === "boolean" ? { veraManual: pending.manual } : {}),
      veraTried: switched?.retry?.veraTried || switched?.tried || [],
      veraLogRetry: !!switched?.retry,
      veraRelease: [stream.name, stream.description || stream.title, pending.resume && stream.behaviorHints?.filename].filter(Boolean).join("\n"),
      veraTraitLabel: [stream.name, stream.description || stream.title].filter(Boolean).join("\n"),
      subtitleLanguage,
      subtitleLanguage2: veraSubtitleLanguage2,
      subtitleMenuLanguage: veraSubtitleMenuLanguage,
      subtitlesStartOff: veraSubtitlesStartOff,
      // "Only for foreign audio": the player decides once it knows which audio plays; a track that
      // doesn't name its language counts as the title's own.
      subtitlesForeign: veraSubtitlesForeign,
      originalLanguage: (await veraOriginalSoon) || "",
      subtitleStyle: {
        size: profile.subtitlesSize,
        offset: profile.subtitlesOffset,
        bold: profile.subtitlesBold,
        text: profile.subtitlesTextColor,
        background: profile.subtitlesBackgroundColor,
        outline: profile.subtitlesOutlineColor,
        opacity: profile.subtitlesOpacity,
      },
      // (a small clip that says why there's no video is told from the video by these: VeraStandIn.kt, StandInSpec.lean)
      veraSize: Math.max(0, Math.round(Number(stream.behaviorHints?.videoSize) || 0)),
      veraRuntime: api.streams.runtimeOf?.(meta, videoId, skipType) || 0,
      url,
      resolvedUrl: veraResolvedOk ? veraResolvedRaw : "",
      mimeType: veraStreamMime || "",
      veraProbed: !!veraStreamMime,
      title: meta.name || state.title || stream.title || "Vera",
      subtitle: episode,
      startMs: veraStart >= 0 ? veraStart : resumeMs,
      ...(fromZero ? { veraFromZero: true } : {}),
      headers,
      subtitles,
      background: meta.background || meta.poster || "",
      poster: meta.poster || "",
      veraAdult,
      veraAdultTitle: api.streams.adultTitle(titleMeta, videoId),
      veraAdultAllowed: veraAdultTitleMarked(titleMeta) && api.streams.adultOn(),
    };
    if (!playback.veraNext.length) playback.veraNext = playback.qualities.map((item) => item.link);
    // (the same file on other servers, as the list stands now: StreamRetrySpec.lean, section 8)
    const veraMirrors = mirrorsEnabled && !torrent
      ? api.streams.mirrors(videoId, hash, { ...(pending.target === "Cast" ? { target: "Cast" } : {}), log: !switched?.retry && !pending.manual })
      : [];
    if (veraMirrors.length) playback.veraMirrors = veraMirrors;
    if (pending.resume) playback.veraResume = veraCarryResume(pending.resume);
    const nextHandoff = {
      ...playback,
      started: Date.now(),
      ...(!isPhone && switched?.restarted ? { resumed: true } : {}),
      // JS-only retry traits & bitrates kept off playback so native.play / Intent / Downloads stay small.
      veraNextTraits: switched?.retry?.veraNextTraits ?? api.streams.traits(videoId, playback.veraNext),
      veraFailedTraits: switched?.retry?.veraFailedTraits || null,
      veraNextRates: switched?.retry?.veraNextRates ?? api.streams.rates(videoId, [...(playback.veraNext || []), playback.hash]),
      veraMaxRetryMbps: switched?.retry?.veraMaxRetryMbps || switched?.maxMbps || 0,
      ...(switched?.retry?.veraMirrorRounds ? { veraMirrorRounds: switched.retry.veraMirrorRounds } : {}),
      ...(switched?.usedMirror ? { veraLogMirror: true } : {}),
      creditsAt: credits && credits.start > 0 ? credits.start : 0,
      requestToken: pending.requestToken,
      veraResume: pending.resume,
      previousPlaybackId: pending.previousPlaybackId,
      hasNextSent: !!playback.next,
    };
    playback.veraLogKind = nextHandoff.veraLogKind = torrent ? "torrent" : "http";
    playback.veraLogTitle = nextHandoff.veraLogTitle = typeof videoId === "string" ? videoId : "";
    playback.veraLogAccount = nextHandoff.veraLogAccount = api.diagnostics.logAccount();
    nextHandoff.veraLogRetry = playback.veraLogRetry;
    if (nextHandoff.veraLogRetry) {
      playback.veraLogAttempt = nextHandoff.veraLogAttempt = api.diagnostics.logAttemptId();
      api.diagnostics.logAdd("player", "trying", {
        title: nextHandoff.veraLogTitle,
        streamKind: nextHandoff.veraLogKind,
        release: nextHandoff.veraRelease,
        attempt: nextHandoff.veraLogAttempt,
      });
    }
    return { playback, nextHandoff };
  }

  function startTvSkipPoll(playback, hash, videoId, viewer) {
    if (isPhone || !api.diagnostics.hasTvSkipGaps() || !videoId || typeof setTimeout !== "function") return;
    const stillPlaying = () => {
      const active = session.getActive();
      return !!(active && active.playbackId === playback.playbackId && loc.hash === hash && api.viewer.current() === viewer);
    };
    (async () => {
      await new Promise((r) => setTimeout(r, 3000));
      for (let i = 0; i < 6 && stillPlaying(); i++) {
        const r = await Promise.resolve(api.diagnostics.tvSkipGaps(hash, videoId)).catch(() => ({ pending: true }));
        if (!stillPlaying()) return;
        if (!r || r.pending) { await new Promise((w) => setTimeout(w, 2000)); continue; }
        if (r.none) return;
        const list = [];
        if (r.intro && Number.isFinite(r.intro.start) && Number.isFinite(r.intro.end)) list.push({ type: "intro", start: r.intro.start, end: r.intro.end });
        if (Number.isFinite(r.outro) && r.outro > 0) list.push({ type: "credits", start: r.outro, end: null });
        if (list.length && native && typeof native.control === "function") native.control({ cmd: "skips", playbackId: playback.playbackId, source: "stremio", list });
        return;
      }
    })().catch((err) => console.warn("[Vera] Stremio skip times", err));
  }

  function attachLateEnrichment({
    playback,
    hash,
    videoId,
    viewer,
    skipType,
    skipMetaId,
    nativeSkips,
    needAsyncSkips,
    subtitles,
    subtitleLanguage,
    veraSubtitleLanguage2,
    subCounts,
    stillPlaying,
    subtitlesMs = 12000,
  }) {
    if (!nativeSkips && api.diagnostics.hasTvSkipGaps() && videoId) {
      startTvSkipPoll(playback, hash, videoId, viewer);
    }
    if (needAsyncSkips && api.diagnostics.hasSkipSegments()) {
      Promise.resolve(api.diagnostics.skipSegments(skipType, skipMetaId, videoId, { async: true })).then((late) => {
        if (!Array.isArray(late) || !late.length) return;
        if (!stillPlaying()) return;
        const active = session.getActive();
        if (!active) return;
        const c = late.find((s) => s && s.type === "credits");
        if (c && c.start > 0 && !active.creditsAt) active.creditsAt = c.start;
        active.skips = late;
        if (native && typeof native.control === "function") native.control({ cmd: "skips", playbackId: playback.playbackId, list: late });
      }).catch(() => {});
    }
    const subscribe = win && typeof win.__veraOnCoreEvent === "function" ? win.__veraOnCoreEvent : null;
    if (subscribe && typeof setTimeout === "function") {
      const sentUrls = new Set(subtitles.map((s) => s && s.url).filter(Boolean));
      let subTimer = null;
      let subStopTimer = null;
      let offSubs = null;
      let checkingSubs = false;
      const stopSubs = () => {
        if (subTimer) { if (typeof clearTimeout === "function") clearTimeout(subTimer); subTimer = null; }
        if (subStopTimer) { if (typeof clearTimeout === "function") clearTimeout(subStopTimer); subStopTimer = null; }
        if (offSubs) { const u = offSubs; offSubs = null; try { u(); } catch (_) {} }
      };
      const activeAtAttach = session.getActive();
      if (activeAtAttach) activeAtAttach.stopSubs = stopSubs;
      const flushSubs = async () => {
        subTimer = null;
        if (checkingSubs || !stillPlaying()) {
          if (!stillPlaying()) stopSubs();
          return;
        }
        checkingSubs = true;
        try {
          const next = await playerState();
          if (!next || !stillPlaying()) return;
          // (started ahead of Stremio's core: it may still have the episode before, and that one's subtitles)
          const has = next.selected?.streamRequest?.path?.id;
          if (videoId && has && String(has) !== String(videoId)) return;
          const fresh = (next.subtitles || []).filter((s) => s && s.url && !sentUrls.has(s.url));
          if (!fresh.length) return;
          const picked = await pickSubtitles(fresh.map((s) => ({ ...s, source: "addon" })), subtitleLanguage, veraSubtitleLanguage2, subCounts);
          const added = [];
          for (const s of picked) {
            if (s && s.url && !sentUrls.has(s.url)) {
              sentUrls.add(s.url);
              added.push({ ...s, start: false });
            }
          }
          if (added.length && native && typeof native.control === "function" && stillPlaying()) {
            native.control({ cmd: "subtitles", playbackId: playback.playbackId, list: added });
          }
        } finally {
          checkingSubs = false;
        }
      };
      const onSubState = (ev) => {
        if (!ev || ev.name !== "NewState" || !Array.isArray(ev.args) || !ev.args.includes("player")) return;
        if (!stillPlaying()) { stopSubs(); return; }
        if (subTimer && typeof clearTimeout === "function") clearTimeout(subTimer);
        subTimer = setTimeout(flushSubs, 250);
      };
      try {
        offSubs = subscribe(onSubState);
        subTimer = setTimeout(flushSubs, 250);
        subStopTimer = setTimeout(stopSubs, subtitlesMs);
      } catch (_) {
        stopSubs();
      }
    }
  }

  async function checkLateNext(target, { poll = false } = {}) {
    if (!target || target.hasNextSent) return false;
    if (nextRouteType(target) === "movie") return false;
    const stillSame = () => {
      const active = session.getActive();
      return !!(active && active === target && !active.pending && active.started &&
        target.playbackId && active.playbackId === target.playbackId &&
        loc.hash === target.hash && api.viewer.current() === (target.viewer || ""));
    };
    const isGuest = () => api.party.isGuest();
    if (!stillSame() || isGuest()) return false;
    const saved = api.nextUp.savedNext(target.hash);
    if (saved) {
      if (saved.link) {
        if (!target.hasNextSent && stillSame() && !isGuest()) {
          target.hasNextSent = true;
          if (native && typeof native.control === "function") {
            native.control({ cmd: "next", playbackId: target.playbackId, next: { title: saved.title || "Next episode", thumbnail: "" } });
          }
          return true;
        }
        return false;
      }
      if (nav && nav.onLine === false) return false;
    }
    if (poll) {
      if (lateNextPolling.has(target)) return false;
      lateNextPolling.add(target);
    } else if (lateNextInFlight.has(target)) {
      return false;
    }
    const maxAttempts = poll && typeof setTimeout === "function" ? 7 : 1;
    const intervalMs = 1300;
    try {
      for (let attempt = 0; attempt < maxAttempts; attempt++) {
        if (attempt > 0 || (poll && lateNextInFlight.has(target))) {
          if (typeof setTimeout !== "function") break;
          await new Promise((r) => setTimeout(r, intervalMs));
        }
        if (!stillSame() || target.hasNextSent || isGuest()) return false;
        if (lateNextInFlight.has(target)) continue;
        lateNextInFlight.add(target);
        let state = null;
        try {
          state = await playerState();
        } catch (_) {
          state = null;
        } finally {
          lateNextInFlight.delete(target);
        }
        if (!stillSame() || target.hasNextSent || isGuest()) return false;
        if (nextRouteType(target, state) === "movie") return false;
        const stateVideoId = state && state.selected && state.selected.streamRequest && state.selected.streamRequest.path && state.selected.streamRequest.path.id;
        if (target.videoId && stateVideoId && String(stateVideoId) !== String(target.videoId)) continue;
        const nv = state && state.nextVideo;
        if (!nv || !nv.id) continue;
        if (target.videoId && String(nv.id) === String(target.videoId)) continue;
        if (!isAiredNext(nv)) { target.hasNextSent = true; return false; }
        if (!nextLink(state)) continue;
        const title = nextTitle(nv);
        target.hasNextSent = true;
        if (native && typeof native.control === "function") {
          native.control({ cmd: "next", playbackId: target.playbackId, next: { title, thumbnail: nv.thumbnail || "" } });
        }
        return true;
      }
      return false;
    } finally {
      if (poll) lateNextPolling.delete(target);
    }
  }

  return {
    describeStream,
    accentFor,
    veraOriginalLanguage,
    veraAudio,
    nextTitle,
    nextLink,
    isAiredNext,
    nextRouteType,
    veraCarryResume,
    veraRestoreResume,
    buildPlaybackPayload,
    attachLateEnrichment,
    startTvSkipPoll,
    checkLateNext,
  };
}
  /* VERA:MODULE vera/bridge/playback/party-video.js */
// Watch Party stand-in NativeVideo adapter, membership poll, route-hold lifecycle, and tick/toast bridges.

function createPartyController({
  tv,
  native,
  api,
  session,
  onRoute,
  startHandoff,
  checkLateNext,
  loc,
  hist,
  win = globalThis,
} = {}) {
  const EventCtor = win?.Event || (typeof Event !== "undefined" ? Event : null);

  // Stand-in for the native player so Watch Party's sync engine can read and control playback.
  class NativeVideo extends EventTarget {
    constructor(playbackId, hash, videoId) {
      super();
      Object.assign(this, { time: 0, length: NaN, stopped: true, rate: 1, buffering: true, seeking: false, checked: 0 });
      this.playbackId = playbackId || "";
      this.hash = hash;
      this.videoId = videoId;
    }
    get currentTime() { return this.time; }
    set currentTime(s) {
      this.time = s;
      native.control({ cmd: "seek", playbackId: this.playbackId, ms: Math.round(s * 1000) });
    }
    get duration() { return this.length; }
    get paused() { return this.stopped; }
    get readyState() { return !this.checked || (this.buffering && !Number.isFinite(this.length)) ? 0 : this.buffering ? 2 : 4; }
    get playbackRate() { return this.rate; }
    set playbackRate(r) {
      this.rate = r;
      native.control({ cmd: "rate", playbackId: this.playbackId, rate: r });
    }
    play() {
      native.control({ cmd: "play", playbackId: this.playbackId });
      return Promise.resolve();
    }
    pause() { native.control({ cmd: "pause", playbackId: this.playbackId }); }
    update(ms, durationMs, paused, buffering, rate) {
      const now = Date.now();
      const expected = this.time + (this.stopped ? 0 : ((now - this.checked) / 1000) * this.rate);
      const jumped = this.checked && Math.abs(ms / 1000 - expected) > 1.5;
      const changed = paused !== this.stopped;
      Object.assign(this, { time: ms / 1000, length: durationMs > 0 ? durationMs / 1000 : NaN, stopped: paused, buffering, checked: now });
      this.rate = rate;
      if (jumped) {
        this.dispatchEvent(new EventCtor("seeking"));
        this.dispatchEvent(new EventCtor("seeked"));
      }
      if (changed) this.dispatchEvent(new EventCtor(paused ? "pause" : "play"));
      this.dispatchEvent(new EventCtor("timeupdate"));
    }
  }

  tv.partyToast = (text) => native.control({ cmd: "toast", text });

  // Android names the playback a tick is from so stale ticks are dropped; iOS omits playbackId.
  tv.onPartyTick = (ms, durationMs, paused, buffering, rate, playbackId) => {
    const active = session.getActive();
    if (playbackId && (!active || active.pending || active.playbackId !== playbackId)) return;
    if (tv.partyVideo) tv.partyVideo.update(ms, durationMs, paused, buffering, rate);
  };

  let partySeen = "";
  let partyPollTimer = null;

  function resetPartySeen() {
    partySeen = "";
  }

  function stopPartyPoll() {
    if (partyPollTimer) { clearInterval(partyPollTimer); partyPollTimer = null; }
    partySeen = "";
  }

  function partyClosing(route, reason) {
    try {
      if (!route || !route.started || route.veraClosed || !api.party.info()) return;
      api.party.note("closedPlayer", { reason });
    } catch (_) { /* diagnostic never blocks close */ }
  }

  function startPartyPoll() {
    if (partyPollTimer) return;
    const poll = () => {
      const active = session.getActive();
      if (!active || !active.started) { stopPartyPoll(); return; }
      if (!api.party.hasInfo()) return;
      const following = active.partyRoute?.hash === loc.hash;
      if (active.findingNext && active.findingNext(loc.hash)) return;
      if (!following && active.hash !== loc.hash) {
        if (/^#\/player\//.test(loc.hash)) {
          startHandoff();
          return;
        }
        const pid = active.playbackId;
        partyClosing(active, "route left");
        session.clearActive();
        stopPartyPoll();
        native.control({ cmd: "close", playbackId: pid });
        return;
      }
      const info = api.party.info();
      const now = JSON.stringify(info);
      if (now === partySeen) return;
      partySeen = now;
      native.control({
        cmd: "party",
        playbackId: active.playbackId,
        on: !!info,
        host: !!(info && info.host),
        code: info ? info.code : "",
        people: info ? info.people : [],
      });
      if ((!info || info.host) && session.isActive(active) && !active.hasNextSent) {
        checkLateNext(active, { poll: true });
      }
    };
    poll();
    const active = session.getActive();
    if (active && active.started) partyPollTimer = setInterval(poll, 1000);
  }

  // Following a party host resolves the stream on a detail route under the still-open guest player.
  tv.holdPartyRoute = (media) => {
    const active = session.getActive();
    const playing = active?.pending ? active.previousPlayback : active;
    if (!playing?.started || playing.veraClosed || api.party.isHost()) return null;
    if (active !== playing) {
      active.cancel?.();
      session.promotePlaying(playing);
      startPartyPoll();
    }
    const route = { hash: "#/detail/" + [media.type, media.metaId, media.videoId].map(encodeURIComponent).join("/") };
    session.holdPartyRoute(playing, route);
    const release = (how) => {
      if (!session.releasePartyRoute(playing, route)) return;
      if (!session.isActive(playing) || loc.hash !== route.hash) return;
      if (how === "restore" && !playing.veraClosed && /^#\/player\//.test(playing.hash || "")) {
        hist?.replaceState(hist.state, "", playing.hash);
        const PopEv = win.PopStateEvent || (typeof PopStateEvent !== "undefined" ? PopStateEvent : EventCtor);
        win.dispatchEvent(new PopEv("popstate", { state: hist?.state }));
        return;
      }
      onRoute();
    };
    release.current = () => session.isActive(playing) && playing.partyRoute === route && loc.hash === route.hash;
    return release;
  };

  tv.partyHolding = (video) => {
    const active = session.getActive();
    return !!video && tv.partyVideo === video && !!active && !active.pending && !active.veraClosed &&
      active.playbackId === video.playbackId && (active.hash === loc.hash || active.partyRoute?.hash === loc.hash);
  };

  tv.queuePartyRoute = (link, wanted) => {
    const hash = tv.playHash(link);
    if (hash !== loc.hash) tv.partyRouteRequest = { hash, wanted };
  };

  tv.partyFindingNext = () => {
    const active = session.getActive();
    return !!(active?.veraClosed && active.findingNext?.(loc.hash));
  };

  return {
    NativeVideo,
    resetPartySeen,
    startPartyPoll,
    stopPartyPoll,
    partyClosing,
    isPollRunning: () => !!partyPollTimer,
  };
}
  /* VERA:MODULE vera/bridge/playback/core-profile.js */
// The profile Stremio's core has selected, as it last told. The core changes profile a moment before Vera's viewer does:
// a place or "watched" written in between would go to the next viewer. Nothing waits for it: a core that hasn't said is
// "unknown" and holds nothing back, and the few milliseconds between a switch and its event are accepted
// (PlaybackProgressSpec.lean, section 8).
function createCoreProfile({ core, onCoreEvent } = {}) {
  let id = "";
  let asked = 0;
  let told = 0; // (a snapshot asked for up to here is older than what is known)

  function tell(profile, at) {
    id = profile;
    told = at;
  }

  function look() {
    if (typeof onCoreEvent !== "function") return; // (never told of a switch: what it said once can't be relied on)
    const at = ++asked;
    Promise.resolve().then(() => core().getState?.("ctx")).then((ctx) => {
      if (at > told && Array.isArray(ctx?.userProfiles)) tell(ctx.userProfiles.find((p) => p?.selected)?._id || "", at);
    }).catch(() => {});
  }

  onCoreEvent?.((ev) => {
    const event = ev?.name === "CoreEvent" ? ev.args?.event : "";
    if (event === "ProfileSwitched") tell(String(ev.args.args?.uid || ""), asked);
    else if (event === "UserAuthenticated" || event === "UserLoggedOut" || event === "SessionDeleted") tell("", asked);
    else if (asked && ev?.name === "NewState" && (!Array.isArray(ev.args) || ev.args.includes("ctx"))) look();
  });

  return {
    look,
    /** False only when the core is known to be on another profile than [profile] */
    settled: (profile) => !profile || !id || id === profile,
  };
}
  /* VERA:MODULE vera/bridge/playback/next-prepared.js */
// The next episode, prepared while this one still plays: once Vera has picked it (veraNext.ready), what a start waits
// for is asked ahead, so Play Next hands it to the native player without waiting for Stremio's core to load the page.
// Only facts are kept (the stream, its title's details). Who watches, 18+, the viewer's settings and whether anything
// starts are all asked again as it starts (NextEpisodePreloadSpec.lean).

const NEXT_PREPARED_MS = 45 * 60000; // (as long as the pick itself counts: veraNextApp.peek)
const ASK_AGAIN_MS = 30000;

/** NextEpisodePreloadSpec mayPrepare: [verdict] is the start check's; only its yes prepares anything */
function mayPrepareNext({ verdict, direct, alone }) {
  return verdict === "allow" && !!direct && !!alone;
}

/** NextEpisodePreloadSpec usable: whether [prepared] still counts, as things are [now] */
function preparedUsable(prepared, now) {
  return !!prepared && !!now && !!prepared.playbackId && prepared.playbackId === now.playbackId && prepared.hash === now.hash &&
    prepared.viewer === now.viewer && prepared.adultOn === now.adultOn && now.own === true &&
    now.clock < prepared.at + NEXT_PREPARED_MS;
}

/** A stream the player opens by itself: no streaming server, torrent, YouTube or other app in between */
function playsDirectly(stream) {
  return !!stream && !stream.ytId && !stream.infoHash && isDirectHttp(stream.url) && !hasResponseProxyHeaders(stream);
}

/** The picked episode as Stremio's core gives it once its page is there, as far as a start reads it */
function stateOf(hash, stream, meta) {
  const [addon, metaBase, type, metaId, videoId] = hash.split("?")[0].split("/").slice(3, 8).map((part) => {
    try { return decodeURIComponent(part); } catch (_) { return part; }
  });
  if (!type || !metaId || !videoId || meta?.id !== metaId) return null;
  return {
    selected: {
      stream,
      metaRequest: { base: metaBase, path: { type, id: metaId } },
      streamRequest: { base: addon, path: { type, id: videoId } },
    },
    metaItem: { type: "Ready", content: meta },
    stream: null,
    libraryItem: null,
    nextVideo: null,
    subtitles: [],
  };
}

function createNextPreparer({
  api,
  session,
  playHash,
  mayWrite,
  adultCheckMs,
  warm = async () => {},
  isPhone,
  win = globalThis,
  now = () => Date.now(),
} = {}) {
  const kept = new WeakMap(); // (the playback -> what comes after it: it goes with the playback)

  // (a watch party, a cast, a downloaded next episode and the iPhone app go on the usual way)
  const alone = (playback) => !win?.__dxbiIos && playback.veraTarget !== "Cast" && !api.party.info() && !api.nextUp.savedNext(playback.hash)?.link;

  const nowFor = (playback, hash) => ({
    playbackId: playback.playbackId,
    hash,
    viewer: api.viewer.current(),
    adultOn: api.streams.adultOn(),
    own: mayWrite(playback),
    clock: now(),
  });

  async function prepare(playback, pick, hash) {
    const { playbackId, viewer, adultOn, clock } = nowFor(playback, hash);
    // (not asked again while it's being asked, nor after an answer that stays: [state], a refusal or a stream of another kind)
    const entry = { playbackId, hash, viewer, adultOn, at: clock, askAgainAt: Infinity, state: null };
    // (a watch party, a cast or the core's profile can be over by the next look)
    const askAtNextLook = () => { entry.askAgainAt = 0; };
    kept.set(playback, entry);
    const stands = () => kept.get(playback) === entry && session.isActive(playback) && !playback.veraClosed &&
      preparedUsable(entry, nowFor(playback, hash));
    try {
      const stream = await linkedStream(hash);
      const state = stateOf(hash, stream, pick.meta);
      const direct = !!state && playsDirectly(stream);
      if (!direct) return;
      if (!stands()) return askAtNextLook();
      const verdict = await api.streams.startVerdict(hash, { meta: pick.meta, ms: adultCheckMs });
      if (verdict === "unavailable") entry.askAgainAt = now() + ASK_AGAIN_MS;
      if (verdict !== "allow") return;
      if (!mayPrepareNext({ verdict, direct, alone: alone(playback) }) || !stands()) return askAtNextLook();
      await warm(pick.meta, state);
      if (!stands()) return askAtNextLook();
      entry.state = state;
    } catch (err) {
      entry.askAgainAt = now() + ASK_AGAIN_MS;
      console.warn("[Vera] couldn't prepare the next episode", err);
    }
  }

  return {
    /** [playback] told its place: prepares the episode Vera has picked by now, once for each pick and 18+ setting */
    look(playback) {
      if (!playback || playback.pending || playback.veraClosed || !api.nextUp.hasPeek(isPhone) || !alone(playback)) return null;
      const pick = api.nextUp.peek(isPhone, playback.playbackId);
      if (!pick?.hash || !pick.meta) return null;
      const hash = playHash(pick.hash);
      const had = kept.get(playback);
      const at = nowFor(playback, hash);
      if (!at.own || (preparedUsable(had, at) && at.clock < had.askAgainAt)) return null;
      return prepare(playback, pick, hash);
    },

    /** What was prepared for [link] as [closing] goes on to it, else null. Asked once: the close ends it. */
    take(closing, link) {
      const entry = kept.get(closing);
      kept.delete(closing);
      return entry?.state && alone(closing) && preparedUsable(entry, nowFor(closing, playHash(link))) ? entry : null;
    },

    /** Whether [entry] still counts for the start it was taken for ([pending]) */
    stillUsable: (entry, pending) => !!entry?.state && !pending.switched && !pending.target && !api.party.info() &&
      preparedUsable(entry, { ...nowFor(pending, pending.hash), playbackId: entry.playbackId }),
  };
}
  /* VERA:MODULE vera/bridge/playback/diary.js */
// The watch diary's input from the native players (vera/stats/plays.js has the page's side): a playback starts, goes on and
// closes. Nothing in playback waits for it, and none of it decides anything here.
// Longer between two reports, and the page or the phone slept
const TICK_GAP_MS = 15000;

/** What was played since the last report (WatchDiarySpec.lean, playedSince). moved: how far the place went on. */
function playedSince({ passed, moved, paused, cast }) {
  const both = Math.max(0, Math.min(passed, moved));
  if (passed >= TICK_GAP_MS) return cast ? both : 0;
  return paused ? both : Math.max(0, passed);
}

function createPlaybackDiary({ api, now = Date.now } = {}) {
  const tell = (what, about) => {
    try { api.diagnostics[what](about); } catch (err) { console.warn("[Vera] the watch diary", err); }
  };
  const count = (active, timeMs, paused) => {
    const last = active.diary || { ms: 0, playingSince: 0, timeMs };
    const at = now(), passed = last.playingSince ? Math.max(0, at - last.playingSince) : 0;
    const ms = last.ms + playedSince({ passed, moved: timeMs - last.timeMs, paused, cast: active.veraTarget === "Cast" });
    active.diary = { ms, playingSince: paused ? 0 : at, timeMs };
    return ms;
  };

  return {
    /** Handed to the player. state: Stremio's, or the one a prepared episode was started from. */
    started(playback, state) {
      const meta = state?.metaItem?.type === "Ready" ? state.metaItem.content : null;
      tell("diaryStart", { playbackId: playback.playbackId, viewer: playback.viewer, selected: state?.selected, meta });
    },
    progress(active, timeMs, durationMs, paused) {
      tell("diaryProgress", { playbackId: active.playbackId, timeMs, durationMs, playedMs: count(active, timeMs, !!paused) });
    },
    /**
     * The player closed. [closing]: the page's own playback, null when it had let go of it. playerMs: how long the player
     * itself says it played, null when it doesn't say. It is over when it was watched to the end. If not, the same video goes on in the same line
     * for ten minutes: another stream or quality, the TV, or a short break (WatchDiarySpec.lean, joins).
     */
    closed({ closing, playbackId, timeMs, durationMs, ended, error, switched, playerMs = null, creditsAt = [] }) {
      // (the player's own count has what came after the last report; on a TV the page counts)
      const own = playerMs !== null && closing?.veraTarget !== "Cast";
      const pageMs = !closing ? 0 : own ? closing.diary?.ms || 0 : count(closing, timeMs, !closing.diary?.playingSince);
      const longer = (playerMs || 0) > pageMs;
      const finished = !switched && veraFinished(timeMs, durationMs, ended, error, creditsAt);
      tell("diaryClose", {
        playbackId, durationMs, ...(error ? {} : { timeMs }), finished, retry: !finished,
        ...(longer ? { playedMs: playerMs, resumed: true } : closing ? { playedMs: pageMs } : {}),
      });
    },
  };
}
  /* VERA:MODULE vera/bridge/playback/retry-close.js */
// Automatic stream retry, Continue Watching verification, and the 5-step closeHandoff state machine.

function parseMirrorHttpStatus(error) {
  const m = /\bHTTP\s*(\d{3})\b/i.exec(String(error || ""));
  return m ? Number(m[1]) : 0;
}

const linkKey = (link) => String(link || "").split("?")[0];

// The same file on another server: all of [links] asked, half a second apart or as soon as the one before says no. The first
// that answers plays, since they are one file; after VERA_MIRROR_WAIT_MS none does. A link that said no is in [failed].
function firstMirror(links, check, current, failed) {
  return new Promise((resolve) => {
    let started = 0;
    let done = false;
    const timers = [];
    const finish = (link) => {
      if (done) return;
      done = true;
      timers.forEach((t) => clearTimeout(t));
      resolve(link);
    };
    const start = () => {
      if (done || started >= links.length) return;
      if (!current()) { finish(null); return; }
      const link = links[started++];
      if (started < links.length) timers.push(setTimeout(start, 500));
      Promise.resolve(check(link)).catch(() => null).then((ok) => {
        if (done) return;
        if (ok && linkKey(ok) === linkKey(link)) { finish(ok); return; }
        failed.push(link);
        if (failed.length === links.length) finish(null);
        else start();
      });
    };
    timers.push(setTimeout(() => finish(null), VERA_MIRROR_WAIT_MS));
    start();
  });
}

// Speculative 500 ms pre-fetch hedge on the next candidate while strictly preserving
// PickerSpec priority order and tried-set semantics.
async function veraRetryStream(playback, check, current, { failureCode = "", checkMirror = null } = {}) {
  const key = (link) => link.split("?")[0];
  const tried = new Set([...(playback.veraTried || []), key(playback.hash)]);
  playback.veraUsedMirror = false;
  const rounds = playback.veraMirrorRounds || 0;
  const mirrors = checkMirror ? mirrorRetryLinks(playback.veraMirrors, { failureCode, tried, rounds }) : [];
  if (mirrors.length) {
    playback.veraMirrorRounds = rounds + 1;
    const failed = [];
    const good = await firstMirror(mirrors, checkMirror, current, failed);
    if (!current()) return null;
    for (const link of good ? [...failed, good] : mirrors) tried.add(key(link));
    if (good) {
      playback.veraTried = [...tried];
      playback.veraUsedMirror = true;
      return good;
    }
  }
  const ordered = orderRetryStreams(playback.veraNext, {
    traitsByLink: playback.veraNextTraits,
    failedTraits: playback.veraFailedTraits,
    ratesByLink: playback.veraNextRates,
    maxRetryMbps: playback.veraMaxRetryMbps,
    tried,
  });
  const hedged = new Map();
  for (let i = 0; i < ordered.length; i++) {
    const link = ordered[i];
    if (!current()) { hedged.clear(); return null; }
    if (tried.has(key(link))) continue;
    tried.add(key(link));
    const p = hedged.has(link) ? hedged.get(link) : check(link);
    hedged.delete(link);
    let hedgeTimer = null;
    const nextCandidate = ordered[i + 1];
    if (nextCandidate && !tried.has(key(nextCandidate)) && !hedged.has(nextCandidate) && typeof setTimeout === "function") {
      hedgeTimer = setTimeout(() => {
        hedgeTimer = null;
        if (!current() || tried.has(key(nextCandidate)) || hedged.has(nextCandidate)) return;
        hedged.set(nextCandidate, Promise.resolve(check(nextCandidate)).catch(() => null));
      }, 500);
    }
    const checked = await p;
    if (hedgeTimer !== null && typeof clearTimeout === "function") clearTimeout(hedgeTimer);
    if (!current()) { hedged.clear(); return null; }
    // Only accept the exact candidate (ignore same-resolution substitutions from qualityLink).
    if (checked && key(checked) === key(link)) {
      hedged.clear();
      playback.veraTried = [...tried];
      return checked;
    }
  }
  hedged.clear();
  playback.veraTried = [...tried];
  return null;
}

function createRetryCloseController({
  tv,
  native,
  api,
  session,
  core,
  dispatch,
  playerState,
  note,
  toast,
  isPhone: PHONE,
  mirrorsEnabled = false,
  stopPartyPoll,
  discardNextRoute,
  startHandoff,
  nextLink,
  isAiredNext,
  mayWrite = (playback) => playback.viewer === api.viewer.current(),
  handOverRefused = () => {},
  takePrepared = () => null,
  coreArrived = async () => {},
  diary = null,
  loc,
  hist,
  nav,
  win = globalThis,
} = {}) {
  const veraViewerAt = () => api.viewer.current();
  const online = () => nav?.onLine !== false;

  // (P0-A) A player link may play only when its own stream is allowed for its title now (a detail route opens the
  // title page, whose list is already filtered)
  const isPlayerLink = (link) => /^#?\/player\//.test(String(link || ""));
  const linkAllowed = async (link, opts) => !isPlayerLink(link) || (await api.streams.linkVerdict(link, opts).catch(() => "unavailable")) === "allow";
  const linkCastable = async (link) => {
    if (!isPlayerLink(link)) return true;
    const st = await linkedStream(link).catch(() => null);
    if (!st) return true;
    const check = win && win.__dxbi && typeof win.__dxbi.veraIsCastableStream === "function"
      ? win.__dxbi.veraIsCastableStream
      : null;
    return check ? !!check(st) : true;
  };

  async function nextLinkFor(state, stillWanted = () => true, { closeTarget, heard, lent = null } = {}) {
    const castOnly = closeTarget === "Cast";
    const sel = state && state.selected;
    const mp = sel && sel.metaRequest && sel.metaRequest.path;
    if (!isAiredNext(state?.nextVideo)) return null;
    if (api.streams.hasFindStream() && mp && state.nextVideo) {
      // (lent: a slow start's switch, which the next episode doesn't go by, but by the stream they had)
      const h = !lent ? api.streams.hints(sel.stream) : lent.like ? api.streams.hints(lent.like) : null;
      const media = { type: mp.type, metaId: mp.id, videoId: state.nextVideo.id, hints: { ...(h ? { bingeGroup: h.bingeGroup, quality: h.quality } : {}), ...(heard ? { heard } : {}) } };
      const findOpts = castOnly ? { replace: true, timeoutMs: 8000, target: "Cast" } : { replace: true, timeoutMs: 8000 };
      const found = await api.streams.findStream(media, stillWanted, { ...findOpts, nextEpisode: true }).catch(() => null);
      if (!stillWanted()) return null;
      if (found && found.link) {
        const foundLink = found.link.startsWith("#") ? found.link : `#${found.link}`;
        if (!castOnly || await linkCastable(foundLink)) return foundLink;
      }
    }
    if (!stillWanted()) return null;
    // (P0-A #6: Stremio's own next-episode link is the last fallback; one not allowed now, or whose file is another
    // episode's, ends autoplay)
    const fallback = nextLink(state) || null;
    if (!fallback) return null;
    if (castOnly && !(await linkCastable(fallback))) return null;
    const ok = await linkAllowed(fallback, { sameVideo: true });
    return ok && stillWanted() ? fallback : null;
  }

  async function markFinished(videoId, current, state) {
    if (state === undefined) state = await playerState(Date.now() + 4000);
    if (!current()) return;
    const selectedVideo = state?.selected?.streamRequest?.path?.id;
    if (videoId && selectedVideo && selectedVideo !== videoId) return;
    const meta = (state && state.metaItem && state.metaItem.content) || {};
    if (meta.id && meta.type === "movie") {
      if (state?.libraryItem?.state?.flaggedWatched) return;
      try { core().dispatch({ action: "Ctx", args: { action: "LibraryItemMarkAsWatched", args: { id: meta.id, is_watched: true } } }); } catch (_) { /* best-effort */ }
    } else {
      const video = videoId && (meta.videos || []).find((v) => v.id === videoId);
      if (video) dispatch({ action: "Player", args: { action: "MarkVideoAsWatched", args: [video, true] } });
    }
  }

  // Mobile-only Continue Watching diagnostic check (stripped from tv target via __VERA_TARGET__).
  function veraContinueCheck(closing, timeMs, durationMs, ended, error, next) {
    if (typeof __VERA_TARGET__ !== "undefined" && __VERA_TARGET__ === "tv") return;
    try {
      const check = shouldCheckContinueWatching({
        isPhone: PHONE,
        closing,
        timeMs,
        durationMs,
        ended,
        error,
        next,
        currentViewer: veraViewerAt(),
        logEnabled: api.diagnostics.logEnabled(),
      });
      if (!check) return;
      setTimeout(() => veraCheckContinue(check.id, check.title, check.owner, true), 10000);
    } catch (_) { /* diagnostic only */ }
  }

  const veraCheckContinue = typeof __VERA_TARGET__ === "undefined" || __VERA_TARGET__ !== "tv" ? async function veraCheckContinue(id, title, owner, first) {
    try {
      const same = () => veraViewerAt() === (owner.viewer || "") &&
        (owner.account === undefined || api.diagnostics.logAccountOrEmpty() === owner.account);
      if (!same() || !win.core?.getState || !api.engine.hasViewOf()) return;
      const raw = await win.core.getState("continue_watching_preview");
      if (!same() || !raw || !Array.isArray(raw.items)) return;
      const coreItem = (Array.isArray(raw?.items) ? raw.items : []).find((i) => i && ((i.libraryItem && i.libraryItem._id) || i._id || i.id) === id);
      const sent = api.engine.viewOf("continue_watching_preview", raw);
      const row = sent && Array.isArray(sent.items) ? sent.items.find((i) => i && i.id === id) : null;
      const episode = title !== id && String(title).startsWith(id + ":");
      if (row && episode && !row.videoId) return;
      const right = !!row && !(episode && row.videoId !== title);
      if (!first) {
        if (right) api.diagnostics.logAdd("library", "refreshed", { title, account: owner.account });
        return;
      }
      if (right) return;
      let state, item = null;
      if (row) state = "other episode";
      else if (coreItem) {
        const verdict = api.engine.verdict(coreItem.type, id);
        if (verdict !== false) return;
        state = "filtered";
      } else {
        const ctx = await win.core.getState("ctx").catch(() => null);
        if (!same()) return;
        const uid = ctx?.profile?.auth?.user?._id;
        const storage = win.localStorage || (typeof localStorage !== "undefined" ? localStorage : null);
        if (uid && storage) {
          for (const key of ["library_recent", "library"]) {
            try {
              const saved = JSON.parse(storage.getItem(key) || "null");
              if (saved && saved.uid === uid && saved.items && saved.items[id]) { item = saved.items[id]; break; }
            } catch (_) { /* missing or malformed */ }
          }
        }
        state = uid ? api.diagnostics.logLibraryState(item, false) : undefined;
        if (state === "watched") return;
      }
      const s = (item && item.state) || {};
      api.diagnostics.logAdd("home", "missing", {
        title, state, account: owner.account,
        position: item ? Math.round((Number(s.timeOffset) || 0) / 1000) : undefined,
        length: s.duration > 0 ? Math.round(s.duration / 1000) : undefined,
      });
      api.engine.repush(["continue_watching_preview"]);
      setTimeout(() => veraCheckContinue(id, title, owner, false), 3000);
    } catch (_) { /* diagnostic never blocks close */ }
  } : null;

  function veraLogPlayerClose(closing, rendered, failed, code) {
    if (closing && veraViewerAt() !== (closing.viewer || "")) return;
    const details = {
      title: closing?.veraLogTitle,
      ...(typeof closing?.veraLogAccount === "string" ? { account: closing.veraLogAccount } : {}),
      errorCode: code,
      streamKind: closing?.veraLogKind,
      release: closing?.veraRelease,
      attempt: closing?.veraLogAttempt,
    };
    if (failed && !Number.isInteger(code)) api.diagnostics.logAdd("player", "failed", details);
    if (closing?.veraLogRetry && !rendered) api.diagnostics.logAdd("player", failed ? "retryFailed" : "closed", details);
  }

  // Step 1 of closeHandoff: update retry trait/bandwidth narrowing, record play note & veraPlayed synchronously.
  function recordCloseOutcome({ closing, error, veraSwitch, veraResumed, veraFailed, veraRendered, retrying, mirrored = false, onTv = false }) {
    if (retrying) {
      narrowRetryFailure(closing, { veraFailed, traitsOfLabel: api.streams.traitsOfLabel });
    }
    // (what a TV played or couldn't says nothing about this phone's decoders: veraTvMs is the time on it)
    if (closing.veraRelease) {
      const veraLabel = closing.veraTraitLabel || closing.veraRelease;
      if (!onTv && isDecoderFailure(veraFailed, error, veraResumed)) api.streams.playNote(veraLabel, true);
      else if (!error && (closing.veraPlayedMs || 0) - (closing.veraTvMs || 0) >= 120000) api.streams.playNote(veraLabel, false);
    }
    const veraSince = closing.playingSince && Date.now() - closing.playingSince < 15000 ? Date.now() - closing.playingSince : 0;
    const veraPlayedMs = Math.max((closing.veraPlayedMs || 0) + veraSince, !PHONE ? closing.veraNativePlayedMs || 0 : 0);
    const outcome = classifyCloseOutcome({ error, veraFailed, veraResumed, veraRendered, playedMs: veraPlayedMs });
    if (mirrorsEnabled && closing.veraLogMirror) {
      note(`[vera:mirrors] ${JSON.stringify({ event: "played", mirrorSucceeded: !error, httpStatus: parseMirrorHttpStatus(error) })}`);
    }
    let veraWas = null;
    if (api.streams.hasPlayed() && !veraSwitch) {
      // (kind: how long the link is skipped. heard: the language of the sound that played, when it wasn't the video's own)
      const more = {
        ...(outcome.closeTransient ? { transient: true } : {}),
        ...(outcome.kind ? { kind: outcome.kind } : {}),
        ...(outcome.played10 && closing.veraHeard ? { heard: closing.veraHeard } : {}),
        // (its server went away while it played: what goes on from here is what's kept for next time, not this link)
        ...(mirrored && outcome.lateDrop ? { goesOn: true } : {}),
      };
      veraWas = veraResumed
        ? api.streams.played(outcome.played10, outcome.closeFailed, {
            playbackId: closing.playbackId,
            viewer: closing.viewer,
            linkFailed: !!(outcome.closeFailed && outcome.linkError && !outcome.transient),
            ...more,
          })
        : api.streams.played(outcome.played10, outcome.closeFailed, ...(Object.keys(more).length ? [more] : []));
    }
    return { veraWas, outcome };
  }

  // Step 2 of closeHandoff: validate Quality switch or run automatic stream retry (plus external-player offer).
  // [ownPick]: a stream the viewer tapped, which no other one replaces (PlaybackProgressSpec.lean, afterFailure).
  // [offer]: the switch is one a slow connection was offered (veraOfferOf), not a pick from the Quality menu.
  async function resolveQualityOrRetry({ closing, ended, error, veraSwitch, offer, veraResumed, veraFailed, retrying, ownPick, tok, current, cancelled, endTransition, closeTarget }) {
    const castOnly = closeTarget === "Cast";
    const offered = offer
      ? {
          ...(offer.maxMbps > 0 ? { maxMbps: offer.maxMbps } : {}),
          ...(offer.slowStart || offer.source ? { lend: true } : {}),
          ...(offer.exact ? { exact: true } : {}),
        }
      : null;
    let veraTo = veraSwitch && !error && !ended && /^#\/player\//.test(veraSwitch) ? veraSwitch : null;
    if (veraTo && !cancelled()) {
      try {
        if (api.streams.hasQualityLink()) {
          veraTo = veraResumed
            ? await api.streams.qualityLink(veraSwitch, { resumedPlaybackId: closing.playbackId, current: () => current() && !cancelled(), ...(castOnly ? { target: "Cast" } : {}), ...offered })
            : castOnly || offered
              ? await api.streams.qualityLink(veraSwitch, { ...(castOnly ? { target: "Cast" } : {}), ...offered })
              : await api.streams.qualityLink(veraSwitch);
        } else {
          veraTo = (await linkAllowed(veraSwitch)) && (!castOnly || await linkCastable(veraSwitch)) ? veraSwitch : null;
        }
      } catch (_) {
        // (P0-A #8: a failed Quality check plays the switch only when the link itself is allowed now)
        veraTo = (await linkAllowed(veraSwitch)) && (!castOnly || await linkCastable(veraSwitch)) ? veraSwitch : null;
      }
    }
    if (veraResumed && veraSwitch) api.streams.played(false, false, { playbackId: closing.playbackId, viewer: closing.viewer });
    if (!current()) return { aborted: true, veraTo: null };
    if (retrying && !cancelled() && online()) {
      const askLink = async (link, mirror) => {
        try {
          if (api.streams.hasQualityLink()) {
            if (mirror) return await api.streams.qualityLink(link, { exact: true, mirror: true, ...(castOnly ? { target: "Cast" } : {}) });
            return castOnly
              ? await api.streams.qualityLink(link, { exact: true, target: "Cast" })
              : await api.streams.qualityLink(link, { exact: true });
          }
          return (await linkAllowed(link)) && (!castOnly || await linkCastable(link)) ? link : null;
        } catch (_) { return null; }
      };
      // (a kids profile is asked again too: the title may have been hidden since it started)
      const askMirror = async (link) => {
        if (api.viewer.isKids()) {
          const title = parseDetailRoute(veraDetailRouteForPlayer(link));
          if (!title || !(await api.viewer.kidsAllowed(title.type, title.id).catch(() => false))) return null;
        }
        return askLink(link, true);
      };
      const mirrorCount = mirrorsEnabled && isMirrorRetryCode(veraFailed) && closing.veraMirrors?.length || 0;
      veraTo = ownPick ? null : await veraRetryStream(closing, (link) => askLink(link, false), () => current() && !cancelled() && online(),
        { failureCode: veraFailed, checkMirror: mirrorsEnabled ? askMirror : null });
      if (!current()) return { aborted: true, veraTo: null };
      if (mirrorCount && !ownPick) {
        note(`[vera:mirrors] ${JSON.stringify({ event: "retry", usedMirror: !!closing.veraUsedMirror, httpStatus: parseMirrorHttpStatus(error), mirrorCount })}`);
      }
      const retryCancelled = cancelled() || !online();
      if (veraTo && !retryCancelled) {
        api.streams.retried(veraTo);
        // (its server said no, or sent something else: that's not this device's doing)
        const linkFailed = /^ERROR_CODE_IO_(?:BAD_HTTP_STATUS|FILE_NOT_FOUND|INVALID_HTTP_CONTENT_TYPE)$/.test(veraFailed);
        toast(closing.veraUsedMirror ? "Trying the same file on another server…" : linkFailed ? "That stream isn't working right now. Trying the next one…" : `That stream couldn't play on ${PHONE ? "this phone" : "this TV"}. Trying the next one…`, 4000);
      } else if (!retryCancelled && !veraResumed && VERA_OFFER_ELSEWHERE.has(veraFailed) && !closing.torrent && !(api.viewer && typeof api.viewer.isKids === "function" && api.viewer.isKids())) {
        if (tok) endTransition();
        try {
          const { veraNextTraits: _nt, veraFailedTraits: _ft, veraNextRates: _nr, veraMaxRetryMbps: _mr, veraMirrors: _ms, veraMirrorRounds: _mn, veraUsedMirror: _um, veraLogMirror: _lm, ...veraOffer } = closing;
          native.veraOfferOtherApp(JSON.stringify(veraOffer), error || "this phone can't play its format");
        } catch (_) { /* error stays as reported */ }
      }
    }
    return { aborted: false, veraTo };
  }

  // Step 3 of closeHandoff: bounded 4 s wait for Core metaItem & libraryItem before markFinished.
  async function waitForFinishedDetails(videoId, current) {
    const waiter = createCoreWaiter("player", win);
    const deadline = Date.now() + 4000;
    let finishedState = null;
    try {
      for (let i = 0; i < 64 && Date.now() < deadline; i++) {
        waiter.resetDirty();
        const st = await playerState(deadline);
        if (!current()) return { aborted: true, state: undefined };
        if (st) finishedState = st;
        const mt = st && st.metaItem && st.metaItem.type;
        const selectedVideo = st?.selected?.streamRequest?.path?.id;
        if (mt && mt !== "Loading" && (!selectedVideo || selectedVideo === videoId) && (st.libraryItem || mt !== "Ready")) break;
        const left = deadline - Date.now();
        if (left <= 0) break;
        if (waiter.isDirty()) continue;
        await waiter.wait(Math.min(250, left));
      }
      const lastMt = finishedState && finishedState.metaItem && finishedState.metaItem.type;
      const lastVideo = finishedState?.selected?.streamRequest?.path?.id;
      if (!lastMt || lastMt === "Loading" || (lastVideo && lastVideo !== videoId) ||
          (lastMt === "Ready" && !finishedState.libraryItem)) {
        finishedState = undefined;
      }
      return { aborted: false, state: finishedState };
    } finally {
      waiter.stop();
    }
  }

  // Step 4 of closeHandoff: resolve Play Next link (saved download -> pre-prepared peek/link -> findStream fallback).
  async function resolveNextEpisode({ closing, veraWas, hash, playbackId, veraSavedTo, allowNext, current, cancelled, closeTarget }) {
    const castOnly = closeTarget === "Cast";
    let link = null;
    let veraNextCandidate = null;
    let findingNext = false;
    let nextTarget = null;
    if (!allowNext) return { aborted: false, link, veraNextCandidate, findingNext, nextTarget };
    if (veraSavedTo && veraSavedTo.link && !castOnly) {
      link = veraSavedTo.link;
    } else if (veraSavedTo && !castOnly && nav && nav.onLine === false) {
      link = null;
    } else {
      let veraPicked = null;
      const nextOpts = castOnly ? { force: true, target: "Cast" }
        : { force: true, ...(closing.veraHeard ? { heard: closing.veraHeard.trim() } : {}) };
      if (api.nextUp.hasPeek(PHONE)) {
        veraNextCandidate = api.nextUp.peek(PHONE, playbackId, nextOpts);
        if (!veraNextCandidate) {
          veraNextCandidate = await api.nextUp.peekAsync(PHONE, 8000, { playbackId, ...nextOpts }).catch(() => null);
          if (!current()) return { aborted: true };
        }
        if (veraNextCandidate && veraNextCandidate.hash) veraPicked = veraNextCandidate.hash;
      } else {
        veraPicked = castOnly ? null : api.nextUp.link(PHONE, nextOpts);
        if (!veraPicked) {
          veraPicked = await api.nextUp.linkAsync(PHONE, 8000, nextOpts).catch(() => null);
          if (!current()) return { aborted: true };
        }
      }
      if (veraPicked) {
        link = veraPicked;
      } else if (!cancelled()) {
        // (a core that never got this episode still names the one before, whose next is this one)
        const ps = closing.coreLate ? null : await playerState(Date.now() + 4000);
        if (!current()) return { aborted: true };
        const mp = ps && ps.selected && ps.selected.metaRequest && ps.selected.metaRequest.path;
        const nvId = ps && ps.nextVideo && ps.nextVideo.id;
        nextTarget = mp && mp.type && mp.id && nvId ? { type: String(mp.type), metaId: String(mp.id), videoId: String(nvId) } : null;
        const stillWanted = () => session.isActive(closing) && mayWrite(closing) && !closing.veraNextCancelled &&
          (loc.hash === hash || (nextTarget ? matchesNextDetail(loc.hash, nextTarget) : false));
        findingNext = true;
        session.setFindingNext(closing, (h) => (nextTarget ? matchesNextDetail(h, nextTarget) : false));
        link = await nextLinkFor(ps, stillWanted, { closeTarget, heard: nextOpts.heard, lent: veraWas?.lent ? veraWas : null });
        session.setFindingNext(closing, null);
      }
    }
    // (P0-A #6, #7: whatever Play Next found, a prepared pick, a saved episode or Stremio's, plays only when allowed for
    // its title now. A saved episode whose title can't be looked up (offline) still plays when it was saved as clean,
    // as VeraSaved.kt plays such a file on its own: AdultSafetySpec.savedOutcome)
    if (link && isPlayerLink(link)) {
      // (the caller checks the closing is still current, as it does for a findStream answer that left the player)
      const verdict = await api.streams.linkVerdict(link).catch(() => "unavailable");
      const savedClean = !!veraSavedTo && veraSavedTo.link === link && veraSavedTo.veraAdult === "clean";
      const castOk = !castOnly || await linkCastable(link);
      const barred = veraSavedTo?.link === link && veraSavedTo.veraAdult === "adult" && !api.streams.adultOn();
      if (barred || !castOk || (verdict !== "allow" && !(verdict === "unavailable" && savedClean))) {
        if (veraNextCandidate) veraNextCandidate = null;
        link = null;
      }
    }
    return { aborted: false, link, veraNextCandidate, findingNext, nextTarget };
  }

  // Step 5 of closeHandoff: handle post-close errors (manual pick failure, direct-resume fallback, spare retry).
  async function handlePostCloseError({ closing, error, retrying, canResumeFallback, ownPick, goesOnAt, veraWas, veraResumed, outcome, tok, cancelled, markHanded, closeTarget }) {
    if (cancelled()) return;
    if (ownPick) {
      toast(`That stream didn't play: ${error}. Pick another one.`, 7000);
      api.engine.pickFailed(veraWas?.videoId || closing.videoId);
      return;
    }
    if (error && canResumeFallback) {
      const veraFallback = outcome.transient ? { ...veraResumed, transient: true } : veraResumed;
      note(`[vera:resume] closed with error ${JSON.stringify({ id: String(veraResumed.videoId || veraResumed.id || "").slice(0, 60), transient: !!outcome.transient, lateDrop: !!outcome.lateDrop })}`);
      if (tok && native.veraResumeFallback && veraResumed.type && veraResumed.id) {
        native.veraResumeFallback(tok, veraFallback);
        markHanded();
      } else {
        api.engine.resumeFailed({ ...veraFallback, nextToken: 0 });
      }
      return;
    }
    if (closeTarget === "Cast") {
      if (error) toast(`This stream couldn't play: ${error}. Try another one.`, 7000);
      return;
    }
    // (PlaybackProgressSpec.lean, maySpare: offline every stream fails the same way, and the spare would be used up)
    if (!tok && error && !retrying && online() && api.streams.hasQuickPlayNext(PHONE)) {
      const own = () => !session.getActive() && mayWrite(closing);
      await new Promise((r) => setTimeout(r, 500));
      const exp = parseDetailRoute(closing._veraExpectedDetail);
      const cur = parseDetailRoute(loc.hash);
      const detailOk = !exp || (!!cur && cur.type === exp.type && cur.id === exp.id && (!cur.videoId || !exp.videoId || cur.videoId === exp.videoId));
      if (!own() || (!PHONE && !detailOk)) return;
      session.carryStartOnSpare(closing, goesOnAt);
      hist?.arrived?.();
      const label = online() && await api.streams.quickPlayNext(PHONE, closing.videoId, loc.hash, { current: () => own() && online() });
      if (label) return toast(`That stream didn't play. Trying ${label}.`, 5000);
      session.carryStartOnSpare(null);
      if (!own()) return;
    }
    if (error) toast(`This stream couldn't play: ${error}. Try another one.`, 7000);
  }

  async function closeHandoff(timeMs, durationMs, ended, error, next, veraSwitch, veraResumed, hash, playbackId, veraFailed, veraRendered, veraLogCode, nextToken = 0, veraTarget, offer = null, playerMs = null) {
    const tok = Number(nextToken) || 0;
    // (where it played last, not where it began: a cast picked up on the phone goes on there)
    const isCastClose = veraTarget === "Cast";
    const closeTarget = isCastClose ? "Cast" : undefined;
    let handedToNextRoute = false;
    let endedToken = false;
    const endTransition = () => {
      if (endedToken) return;
      endedToken = true;
      native?.veraNextEnd?.(tok);
    };
    const closing = session.getActive();
    const replaceWith = (link, switched = null, { unload = false, next: playNext = null } = {}) => {
      if (!/^#\/player\//.test(link)) return false;
      link = tv.playHash(link);
      discardNextRoute();
      session.armLaunch({
        hash: link,
        nextToken: tok,
        ...(isCastClose ? { target: "Cast", veraCastAuto: true } : {}),
        viewer: closing.viewer,
        fromStart: false,
        resume: null,
        switched: switched && { ...switched, hash: link },
        ...(playNext ? { next: playNext } : {}),
        activeHandoff: null,
      });
      closing?.stopSubs?.();
      session.clearActive();
      const sameRoute = loc.hash === link;
      // P2-3: Play Next staying on #/player/... skips Stremio Web's route unmount, so flush Action::Unload synchronously.
      if (unload && /^#\/player\//.test(loc.hash)) {
        try { dispatch({ action: "Unload" }); } catch (_) { /* best-effort unload */ }
      }
      loc.replace(link);
      handedToNextRoute = !!tok;
      if (sameRoute) startHandoff();
      return true;
    };
    try {
      const logPlayback = closing?.hash === hash && playbackId && closing.playbackId === playbackId ? closing : null;
      veraLogPlayerClose(logPlayback, veraRendered, !!(error || veraFailed || veraLogCode), veraLogCode);
      // (the line is its viewer's and that video's, wherever the page is by now)
      if (playbackId && !logPlayback?.pending) {
        diary?.closed({
          closing: logPlayback, playbackId, timeMs, durationMs, ended, error, switched: !!veraSwitch,
          playerMs: Number.isFinite(playerMs) ? playerMs : null, creditsAt: [logPlayback?.creditsAt, logPlayback?.veraPlayerCreditsAt],
        });
      }
      if (PHONE && logPlayback && typeof setTimeout === "function") setTimeout(() => api.engine.repush(["continue_watching_preview"]), 1500);
      const current = () => session.isActive(closing) && loc.hash === hash &&
        mayWrite(closing) && !closing.takenBack &&
        (veraResumed?.accountGen == null || veraResumed.accountGen === api.viewer.resumeGeneration());
      if (!logPlayback || closing.pending || !current()) {
        if (logPlayback && !closing.pending) {
          logPlayback.stopSubs?.();
          session.clearActive();
          stopPartyPoll();
          if (!PHONE) api.diagnostics.tv2Finding(false);
          if (loc.hash === hash) hist?.back();
          else handOverRefused(logPlayback);
        }
        if (error) note(`player closed (page had moved on), error: ${error}`);
        return;
      }
      closing.stopSubs?.();
      stopPartyPoll();
      if (!PHONE) api.diagnostics.tv2Finding(false);
      session.beginClosing(closing, { saving: !error && !veraSwitch, nextToken: tok });
      const cancelled = () => !!(closing.veraNextCancelled || (tok && session.isCalledOff(tok)));
      if (cancelled() && !closing.savingClose) {
        tv.cancelNext(tok);
        return;
      }
      note(`player closed at ${Math.round(timeMs / 1000)}/${Math.round(durationMs / 1000)} s${ended ? ", ended" : ""}${next ? ", next" : ""}${error ? `, error: ${error}` : ""}`);

      const canResumeFallback = veraResumed && api.engine.hasResumeFailed();
      const mirrorEligible = !!(mirrorsEnabled && !canResumeFallback && isMirrorRetryCode(veraFailed) && closing.veraMirrors?.length > 0);
      let retrying = !canResumeFallback && !!veraFailed && (closing.veraNext?.length > 0 || mirrorEligible);
      const { veraWas, outcome } = recordCloseOutcome({ closing, error, veraSwitch, veraResumed, veraFailed, veraRendered, retrying, mirrored: mirrorEligible, onTv: isCastClose });
      // (a stream the viewer tapped: the app opens its list again instead of playing another one. The older TV page has no
      // such list, and there Continue Watching counts as tapped too: it goes on by itself)
      const manual = closing.veraManual ?? !!veraWas?.manual;
      const ownPick = !canResumeFallback && !!error && manual && api.engine.hasPickFailed();
      const goesOnAt = retryStart(closing, timeMs, veraRendered);
      const goesOn = (ms) => ({ ms, fromZero: goesOnAt === 0, viewer: closing.viewer, automatic: true });
      tv.partyVideo = null;

      const veraSavedTo = api.nextUp.savedNext(closing.hash);
      // (started ahead of Stremio's core, and closed before that had the episode: what the close itself keeps is kept by
      // now, and what the core is told waits for it, while the page is still this one's: NextEpisodePreloadSpec.lean,
      // mayTellAtClose)
      if (closing.coreLate && !error) {
        await coreArrived(closing);
        if (closing.coreLate || !current()) note(`closed before the page had this episode: its place at ${Math.round(timeMs / 1000)} s isn't saved`);
        if (!current()) return;
      }
      if (!error && durationMs > 0 && timeMs === 0 && closing.veraAtZero === true && !closing.coreLate) {
        dispatch({ action: "Player", args: { action: "Seek", args: { time: 0, duration: Math.round(durationMs), device: "dxbi-tv" } } });
        dispatch({ action: "Player", args: { action: "PausedChanged", args: { paused: true } } });
      }
      if (timeMs > 0 && !error) tv.onProgress(timeMs, durationMs, true, playbackId);

      const qr = await resolveQualityOrRetry({ closing, ended, error, veraSwitch, offer, veraResumed, veraFailed, retrying, ownPick, tok, current, cancelled, endTransition, closeTarget });
      if (qr.aborted) return;
      if (qr.veraTo && /^#\/player\//.test(qr.veraTo) && !cancelled() && (!retrying || online())) {
        const sourceSwitch = !retrying && offer?.source === true;
        const triedKeys = sourceSwitch ? [...new Set([...(closing.veraTried || []), closing.hash.split("?")[0]])] : closing.veraTried || [];
        // (PreparedSwitchSpec.lean, triesAfter: one more source, once, however this playback is replaced after that. Only a
        // pick of their own from Quality starts it again)
        const sourceTries = retrying || offer ? (closing.veraSourceTries || 0) + (sourceSwitch ? 1 : 0) : 0;
        replaceWith(qr.veraTo, {
          hash: qr.veraTo,
          ms: timeMs,
          viewer: closing.viewer,
          // (not known where it was to start: where it closed, 0:00)
          ...(retrying ? goesOn(goesOnAt < 0 ? timeMs : goesOnAt) : {}),
          // (it never got going: where it was to start, like a retry)
          ...(!retrying && offer?.slowStart ? { slowStart: true, ms: goesOnAt < 0 ? timeMs : goesOnAt, fromZero: goesOnAt === 0 } : {}),
          ...(sourceSwitch ? { ms: goesOnAt < 0 ? timeMs : goesOnAt, fromZero: goesOnAt === 0 } : {}),
          ...(sourceTries ? { sourceTries } : {}),
          ...(!retrying && offer?.maxMbps > 0 ? { maxMbps: offer.maxMbps } : {}),
          retry: retrying ? closing : null,
          tried: triedKeys,
          ...(retrying && closing.veraUsedMirror ? { usedMirror: true } : {}),
          ...(!PHONE && closing.resumed ? { restarted: true } : {}),
        });
        return;
      }
      // (only mirrors to ask, and none answered: Play's own spare is next, as without them)
      if (!(closing.veraNext?.length > 0)) retrying = false;
      if ((tok || isCastClose) && error && !retrying && !manual && !veraResumed && !cancelled() && online() && api.streams.hasScopedQuickPlayNext()) {
        let replacedSpare = false;
        const label = await api.streams.quickPlayNext(PHONE, closing.videoId, hash, {
          ...(isCastClose ? { target: "Cast" } : {}),
          current: () => current() && !cancelled() && online(),
          replaceWith: (link) => {
            const spare = "#" + String(link || "").replace(/^#/, "");
            const tries = closing.veraSourceTries > 0 ? { sourceTries: closing.veraSourceTries } : {};
            replacedSpare = current() && !cancelled() && online() && replaceWith(spare, { ...goesOn(goesOnAt), ...tries });
            return replacedSpare;
          },
        });
        if (handedToNextRoute || replacedSpare) {
          if (label) toast(`That stream didn't play. Trying ${label}.`, 5000);
          return;
        }
        if (!current()) return;
      }

      veraContinueCheck(closing, timeMs, durationMs, ended, error, next);
      if (veraSwitch && !error && !ended && !cancelled()) toast(offer?.source ? "No other source is answering right now. Your place was saved." : "That quality's streams aren't answering right now. Your place was saved.", 6000);
      if (ended && !closing.coreLate) dispatch({ action: "Player", args: { action: "Ended" } });

      const finished = !veraSwitch && veraFinished(timeMs, durationMs, ended, error, [closing.creditsAt, closing.veraPlayerCreditsAt]);
      const phone = api.engine.present();
      const videoId = closing.videoId;
      // (REV 140: the TV too; it left a close in the credits unmarked, and past 90% Stremio started it over)
      if (finished) {
        if (!ended && durationMs > 0 && timeMs <= durationMs * 0.9) tv.onProgress(Math.ceil(durationMs * 0.95), durationMs, true, playbackId, 0, true);
        let finishedState;
        if (!error && !veraSwitch) {
          const waited = await waitForFinishedDetails(videoId, current);
          if (waited.aborted) return;
          finishedState = waited.state;
        }
        // (a core that never got this episode has nothing of it to mark)
        if (!closing.coreLate || finishedState?.selected?.streamRequest?.path?.id === videoId) {
          await markFinished(videoId, current, finishedState);
        }
        if (!current()) return;
      }

      session.finishSavingClose(closing);
      if (cancelled()) {
        tv.cancelNext(tok);
        return;
      }
      const guestInParty = api.party.isGuest();
      const allowNext = !!next && !guestInParty && !cancelled();
      const nextRes = await resolveNextEpisode({ closing, veraWas, hash, playbackId, veraSavedTo, allowNext, current, cancelled, closeTarget });
      if (nextRes.aborted) return;
      let { link, veraNextCandidate } = nextRes;
      const { findingNext, nextTarget } = nextRes;
      const stillCurrent = findingNext
        ? (session.isActive(closing) && mayWrite(closing) && (loc.hash === hash || (nextTarget ? matchesNextDetail(loc.hash, nextTarget) : false)))
        : current();
      if (!stillCurrent) return;
      const nextCancelled = cancelled();
      if (nextCancelled) {
        link = null;
        veraNextCandidate = null;
      }

      const veraRestarted = !PHONE && !!closing.resumed;
      const veraExpectedDetail = veraDetailRouteForPlayer(closing.hash);
      const prepared = veraNextCandidate && link && !isCastClose ? takePrepared(closing, link) : null;
      session.clearActive();
      stopPartyPoll();
      if (veraNextCandidate) link = api.nextUp.commit(PHONE, veraNextCandidate);
      if (link && veraSavedTo?.link === link && veraSavedTo.veraAdult === "adult" && !api.streams.adultOn()) link = null;
      if (next && PHONE && !(link && /^#\/player\//.test(link))) endTransition();
      if (!link && allowNext && !nextCancelled && (PHONE || nextTarget) && typeof toast === "function") toast("Couldn't find a stream for the next episode.", 5000);
      if (link) {
        const savedClean = veraSavedTo?.link === link && veraSavedTo.veraAdult === "clean";
        const switched = veraRestarted || savedClean ? { ms: -1, viewer: closing.viewer, restarted: veraRestarted, savedClean } : null;
        if (!allowNext || !replaceWith(link, switched, { unload: true, next: { toldAt: closing.toldAt, prepared } })) loc.replace(link);
      } else if (veraRestarted && veraExpectedDetail) {
        loc.replace(veraExpectedDetail);
      } else if (loc.hash === hash) hist?.back();
      if (phone && api.engine.hasAfterPlaying() && !(link && /^#\/player\//.test(link))) {
        setTimeout(() => api.engine.afterPlaying(videoId, finished, parseDetailRoute(veraExpectedDetail)), 1200);
      }
      closing._veraExpectedDetail = veraExpectedDetail;

      await handlePostCloseError({
        closing, error, retrying, canResumeFallback, ownPick, goesOnAt, veraWas, veraResumed, outcome, tok, cancelled,
        markHanded: () => { handedToNextRoute = true; },
        closeTarget,
      });
    } catch (err) {
      console.warn("[Vera] couldn't finish the Android playback", err);
      if (session.isActive(closing) && closing?.veraClosed) {
        session.clearActive();
        if (loc.hash === hash) hist?.back();
      }
    } finally {
      // (someone else is watching now, and the close stopped there: the page lets go of it)
      if (closing?.veraClosed && session.isActive(closing) && !mayWrite(closing)) {
        session.clearActive();
        if (loc.hash === hash) hist?.back();
      }
      if (tok && !handedToNextRoute && !endedToken) {
        if (session.peekLaunch()?.nextToken === tok) session.discardLaunch();
        endTransition();
      }
    }
  }

  return {
    nextLinkFor,
    markFinished,
    veraContinueCheck,
    veraLogPlayerClose,
    recordCloseOutcome,
    resolveQualityOrRetry,
    waitForFinishedDetails,
    resolveNextEpisode,
    handlePostCloseError,
    closeHandoff,
  };
}
  /* VERA:MODULE vera/bridge/playback.js */
// Playback Handoff Orchestrator for Android TV, Android Phone, and iOS.
// Composes playback-session (single lifecycle state machine) with internal playback modules:
// media-intercept, subtitles, stream-resolve, payload, next-prepared, party-video, and retry-close.

function createPlaybackHandoff({
  host,
  hub,
  tv,
  readSettings,
  dialog = async () => -1,
  toast = () => {},
  findServer = async () => false,
  closeOwnedModal = () => {},
  onBeforeRoute = () => {},
  onAfterRoute = () => {},
  session = createPlaybackSession(),
  plugin = null,
  adultCheckMs,
  win: window = globalThis,
  doc: document = window.document,
  loc: location = window.location,
  hist: history = window.history,
  nav: navigator = window.navigator,
} = {}) {
  const native = host.native;
  const bridge = host.raw;
  const PHONE = host.capabilities.phone;
  // The same file on another server when a link fails (StreamRetrySpec.lean, section 8): Android's native screens, phone and
  // TV. Not the iPhone (serverUp), nor the web TV app, which goes on as it did.
  const mirrorsEnabled = (typeof __VERA_TARGET__ === "undefined" || __VERA_TARGET__ !== "tv") &&
    !host.capabilities.serverUp && host.capabilities.nativeFetch;
  if (window.__dxbiTv) window.__dxbiTv.sameFileMirrors = mirrorsEnabled; // (up-next.js keeps the next episode's too)
  const core = hub.core;
  const api = plugin || createPluginAdapter({ win: window });
  const dismissTorrentPrompt = (owner) => {
    host.callbacks.dismissTorrentPrompt(owner);
    closeOwnedModal(owner);
  };

  const { silenceWebPlayer } = installMediaInterception({ win: window, doc: document, loc: location });

  function note(text) {
    api.diagnostics.note(text);
  }

  function dispatch(action) {
    const d = core().dispatch;
    if (!d) return;
    try { d(action, "player"); } catch (err) { console.warn("[dx.bi TV] dispatch failed", err); }
  }

  async function playerState(deadline) {
    const get = core().getState;
    if (!get) return null;
    let timer = null;
    try {
      if (deadline === undefined) return await get("player");
      const left = deadline - Date.now();
      if (left <= 0) return null;
      const read = get("player");
      if (typeof setTimeout !== "function") return await read;
      return await Promise.race([read, new Promise((resolve) => { timer = setTimeout(() => resolve(null), left); })]);
    } catch (_) {
      return null;
    } finally {
      if (timer !== null && typeof clearTimeout === "function") clearTimeout(timer);
    }
  }

  function veraViewerAt() {
    return api.viewer.current();
  }

  const coreProfile = createCoreProfile({ core, onCoreEvent: hub.onCoreEvent });

  // Asked right before every write to Stremio's core: [playback]'s viewer is still the one here, and the core isn't known
  // to be on someone else's profile (PlaybackProgressSpec.lean, mayWrite)
  function mayWrite(playback) {
    return playback.viewer === veraViewerAt() && coreProfile.settled(api.viewer.profile());
  }

  // 18+ as a video starts, asked after everything else was waited for (AdultSafetySpec.lean, handoffAllowed). A refusal is
  // told as the cover goes (endCover).
  async function mayStart(hash, pending, meta, destinations = []) {
    const verdict = await api.streams.startVerdict(hash, { meta, destinations, ms: adultCheckMs });
    if (verdict === "allow" || (!destinations.length && verdict === "unavailable" && pending.switched?.savedClean)) return true;
    pending.transient = true;
    pending.refused = verdict;
    return false;
  }

  function discardNextRoute() {
    const pending = session.discardLaunch();
    if (pending?.nextToken) native?.veraNextEnd?.(pending.nextToken);
  }

  function closeRoutePlayback(route) {
    if (route?.playbackId && !route.veraClosed) native?.control?.({ cmd: "close", playbackId: route.playbackId });
    if (route?.previousPlaybackId && route.previousPlaybackId !== route.playbackId) {
      native?.control?.({ cmd: "close", playbackId: route.previousPlaybackId });
    }
  }

  // Every Back of Vera's own. Each video played over another left its address in the history, and landing on one would
  // start that video again: on to the page before it (PlaybackProgressSpec.lean, landing).
  let leaving = null;
  function goBack() {
    leaving = { from: location.hash, until: Date.now() + 2000 };
    history?.back();
  }
  tv.goBack = goBack;
  function passOldPlayer(event) {
    if (!leaving) return false;
    const hash = location.hash;
    if (Date.now() > leaving.until || !/^#\/player\//.test(hash) || session.peekLaunch()?.hash === hash ||
        session.getActive()?.hash === hash) {
      leaving = null;
      return false;
    }
    // (a browser tells one step twice, popstate and then hashchange)
    if (event?.type === "hashchange" && leaving.from === hash) return true;
    leaving.from = hash;
    history?.back();
    return true;
  }

  // The video a hand-over was asked over, for as long as it's the one the native player has
  const under = new WeakMap();
  function playingUnder(playback) {
    let id = "";
    try { id = JSON.parse(native.activePlayback?.() || "null")?.playbackId; } catch (_) { /* nothing plays */ }
    return [playback, under.get(playback)].find((p) => id && p?.playbackId === id) || null;
  }

  // A play came to nothing (turned down by the app, refused or called off), and what it was asked over still plays: the
  // page is that one's again, or its place and how it ends would be lost (PlaybackProgressSpec.lean, afterB)
  function takeUpAgain(playback) {
    const playing = playingUnder(playback);
    if (!playing || playing.pending || playing.veraClosed || playing.partyRoute || !mayWrite(playing)) return null;
    Object.assign(playing, { takenBack: true, veraLastTick: null, playingSince: 0 });
    return session.promotePlaying(playing);
  }

  // Stremio's core has that video again a moment after the page. A place told before would land on the other title: it's
  // left out, and the next one counts.
  async function lookTakenBack(playing) {
    const selected = (await playerState())?.selected;
    if (!playing.takenBack || !session.isActive(playing) || location.hash !== playing.hash || !selected ||
        (playing.videoId && selected.streamRequest?.path?.id !== playing.videoId)) return;
    playing.takenBack = false;
    tv.partyVideo = new NativeVideo(playing.playbackId, playing.hash, playing.videoId);
    resetPartySeen();
    startPartyPoll();
  }
  hub.onCoreEvent?.((ev) => {
    const active = session.getActive();
    if (active?.takenBack && ev?.name === "NewState" && (!Array.isArray(ev.args) || ev.args.includes("player"))) lookTakenBack(active);
  });

  // The app turned [refused] down after the page had handed it over
  function handOverRefused(refused) {
    const playing = takeUpAgain(under.get(refused));
    if (!playing) return;
    if (location.hash === playing.hash) lookTakenBack(playing);
    else location.hash = playing.hash;
  }

  const {
    profileSettings,
    startSubtitleLanguage,
    subtitlesMode,
    subtitlesSoon,
    pickSubtitles,
  } = createSubtitleHelper({ core, api, playerState, loc: location, win: window });

  const {
    accentFor,
    veraAudio,
    veraOriginalLanguage,
    veraRestoreResume,
    buildPlaybackPayload,
    attachLateEnrichment,
    startTvSkipPoll,
    checkLateNext,
  } = createPayloadHelper({
    api,
    native,
    session,
    playerState,
    pickSubtitles,
    isPhone: PHONE,
    mirrorsEnabled,
    loc: location,
    doc: document,
    nav: navigator,
    win: window,
  });

  const {
    NativeVideo,
    resetPartySeen,
    startPartyPoll,
    stopPartyPoll,
    partyClosing,
  } = createPartyController({
    tv,
    native,
    api,
    session,
    onRoute,
    startHandoff,
    checkLateNext,
    loc: location,
    hist: history,
    win: window,
  });

  const {
    waitForPlayerReady,
    resolveStreamUrl,
  } = createStreamResolver({
    core,
    bridge,
    native,
    api,
    session,
    readSettings,
    dialog,
    toast,
    findServer,
    dismissTorrentPrompt,
    silenceWebPlayer,
    stopPartyPoll,
    mayStart,
    profileSettings,
    playerState,
    pluginName: PLUGIN_FILENAME,
    isPhone: PHONE,
    mirrorsEnabled,
    loc: location,
    hist: { back: goBack },
    win: window,
  });

  // Asked ahead of the next episode's start: the title's language and colour, each kept where a start looks for it
  const nextPrepared = createNextPreparer({
    api,
    session,
    playHash: (link) => tv.playHash(link),
    mayWrite,
    adultCheckMs,
    warm: (meta, state) => Promise.all([
      veraOriginalLanguage(meta, state).catch(() => ""),
      Promise.resolve().then(() => accentFor(meta)).catch(() => ""),
    ]),
    isPhone: PHONE,
    win: window,
  });

  // [playing] started from what was prepared, before Stremio's core had its page: until it does, a place told there
  // would land on the episode before, or nowhere (NextEpisodePreloadSpec.lean, mayTell)
  const arriving = new WeakMap();
  function watchCore(playing) {
    let look = arriving.get(playing);
    if (look) return look;
    look = (async () => {
      const linked = await linkedStream(playing.hash);
      const { state } = await waitForPlayerReady(playing.hash, linked, linkedTitleOf(playing.hash), () => session.isActive(playing), {}) || {};
      const selected = state?.selected;
      const itsEpisode = selected?.streamRequest?.path?.id === playing.videoId;
      if (itsEpisode && selectsLinkedStream(selected.stream, linked)) {
        playing.coreLate = false;
        if (playing.coreMisses) note("the page has the episode now: its place is saved again");
      } else if (session.isActive(playing) && location.hash === playing.hash) {
        // (15 s without it. Each place told looks again, so it's said at first and about once a minute after that)
        const misses = playing.coreMisses = (playing.coreMisses || 0) + 1;
        if (misses % 4 === 1) {
          const has = !selected ? "nothing" : itsEpisode ? "another stream" : "another episode";
          const text = `the page still has ${has} after ${misses} ${misses === 1 ? "look" : "looks"} of up to 15 s: this episode's place isn't being saved`;
          console.warn(`[Vera] ${text}`);
          note(text);
        }
      }
    })().catch((err) => console.warn("[Vera] waiting for the page to catch up", err)).finally(() => arriving.delete(playing));
    arriving.set(playing, look);
    return look;
  }
  async function coreArrived(playing, ms = 4000) {
    let timer;
    await Promise.race([watchCore(playing), new Promise((resolve) => { timer = setTimeout(resolve, ms); })]);
    clearTimeout(timer);
  }

  const diary = createPlaybackDiary({ api });

  const { closeHandoff } = createRetryCloseController({
    diary,
    tv,
    native,
    api,
    session,
    core,
    dispatch,
    playerState,
    note,
    toast,
    isPhone: PHONE,
    mirrorsEnabled,
    stopPartyPoll,
    discardNextRoute,
    startHandoff,
    nextLink,
    isAiredNext,
    mayWrite,
    handOverRefused,
    takePrepared: nextPrepared.take,
    coreArrived,
    loc: location,
    hist: { back: goBack, arrived: () => { leaving = null; } },
    nav: navigator,
    win: window,
  });

  tv.cancelHandoff = () => {
    const active = session.getActive();
    const had = !!active;
    if (active?.pending) active.cancel?.();
    active?.stopSubs?.();
    const { discarded, previous } = session.cancel();
    tv.partyRouteRequest = null;
    if (discarded?.nextToken) native?.veraNextEnd?.(discarded.nextToken);
    stopPartyPoll();
    closeRoutePlayback(previous);
    if (had && !PHONE) api.diagnostics.tv2Finding(false);
    return had;
  };

  tv.clearResume = () => session.clearResume();

  tv.playHash = (hash) => {
    const url = new URL(location.href);
    url.hash = hash;
    return url.hash;
  };
  tv.playCalledOff = (token) => session.isCalledOff(token);
  tv.canReplaySaved = () => session.canReplaySaved(location.hash);

  tv.playRoute = (hash, token, target, savedReplay, opts = {}) => {
    hash = tv.playHash(hash);
    const viewer = opts && opts.viewer !== undefined ? opts.viewer : api.viewer.rawCurrent();
    const armed = session.armLaunch({
      hash,
      nextToken: token,
      target,
      veraCastAuto: opts && opts.veraCastAuto === true ? true : undefined,
      savedReplay,
      viewer,
      fromStart: !!(opts && opts.fromStart),
      resume: (opts && opts.resume) || null,
      manual: opts?.manual,
    });
    if (!armed.armed) return;
    if (armed.replaced?.nextToken) native?.veraNextEnd?.(armed.replaced.nextToken);
    if (location.hash === hash) {
      startHandoff(true);
    } else {
      location.hash = hash;
    }
  };

  tv.discardSavedReplay = (playbackId) => {
    const active = session.getActive();
    if (!playbackId || active?.playbackId !== playbackId || !active.veraSavedReplay) return;
    const hash = active.hash;
    session.clearActive();
    stopPartyPoll();
    if (location.hash === hash && !session.peekLaunch()) goBack();
  };

  async function startHandoff(reopen = false) {
    const hash = location.hash;
    const prev = session.getActive();
    if (!/^#\/player\//.test(hash) || (!reopen && prev?.hash === hash)) return;
    const launch = session.consumeLaunch(hash, veraViewerAt());
    if (!launch.matched && launch.discarded?.nextToken) {
      native?.veraNextEnd?.(launch.discarded.nextToken);
    }
    const pending = {
      hash,
      pending: true,
      viewer: launch.viewer,
      nextToken: launch.nextToken,
      requestToken: launch.nextToken,
      ...(launch.target !== undefined ? { target: launch.target } : {}),
      ...(launch.veraCastAuto === true ? { veraCastAuto: true } : {}),
      ...(launch.savedReplay !== undefined ? { savedReplay: launch.savedReplay } : {}),
      ...(launch.resume ? { resume: launch.resume } : {}),
      startZero: launch.startZero,
      manual: launch.manual,
      ...(launch.next ? { playNext: launch.next } : {}),
    };
    if (pending.resume) {
      note(`[vera:resume] handoff ${JSON.stringify({ id: String(pending.resume.videoId || pending.resume.id || "").slice(0, 60) })}`);
    }
    pending.switched = session.consumeSwitched(hash, pending.viewer);
    pending.partyWanted = tv.partyRouteRequest?.hash === hash ? tv.partyRouteRequest.wanted : null;
    tv.partyRouteRequest = null;
    if (prev?.pending) prev.cancel?.();
    prev?.stopSubs?.();
    pending.previousPlayback = prev?.pending ? prev.previousPlayback
      : prev?.findingNext || prev?.veraClosed ? null : prev;
    pending.previousPlaybackId = pending.previousPlayback?.playbackId || "";
    pending.endCover = () => {
      const token = pending.nextToken;
      pending.nextToken = 0;
      if (pending.refused) {
        if (token && native?.veraNextRefused?.(token, pending.refused)) return;
        toast(veraAdultDenial(pending.refused).message);
      }
      if (token) native?.veraNextEnd?.(token);
    };
    pending.cancel = () => {
      pending.dismissTorrent?.();
      pending.endCover();
    };
    session.beginPrepare(pending);
    const sameAccount = () => pending.resume?.accountGen == null || pending.resume.accountGen === api.viewer.resumeGeneration();
    const current = () => session.isActive(pending) && !pending.veraNextCancelled && location.hash === hash &&
      veraViewerAt() === pending.viewer && sameAccount() && (!pending.partyWanted || pending.partyWanted());
    if (!PHONE && !pending.previousPlaybackId && !pending.nextToken) {
      api.diagnostics.tv2Finding(true, {
        status: "Starting playback…",
        allowChoose: false,
        onCancel: () => {
          if (!session.isActive(pending) && (!pending.prepared || !session.isActive(pending.prepared))) return;
          tv.cancelHandoff();
          if (location.hash === hash) goBack();
        },
      });
    }
    try {
      if (current()) await prepareHandoff(hash, pending, current, veraViewerAt);
    } catch (err) {
      pending.transient = true;
      console.warn("[Vera] couldn't prepare the Android player", err);
    } finally {
      if (!pending.launched) {
        const owned = session.isActive(pending) || (pending.prepared && session.isActive(pending.prepared));
        if (owned && pending.resume && !pending.veraNextCancelled && location.hash === hash && veraViewerAt() === pending.viewer && sameAccount()) {
          const failedId = pending.resume.videoId || pending.veraVideoId || veraRouteVideoId(hash);
          if (!pending.transient) {
            if (failedId) api.resume.routeFailed(failedId, hash, pending.viewer);
          } else if (pending.brief && failedId) {
            api.resume.routeBrief(failedId, hash, pending.viewer);
          }
          const fallbackInfo = pending.transient ? { ...pending.resume, transient: true } : pending.resume;
          note(`[vera:resume] prepare failed ${JSON.stringify({ id: String(failedId || "").slice(0, 60), transient: !!pending.transient, brief: !!pending.brief })}`);
          if (pending.nextToken && native.veraResumeFallback) {
            native.veraResumeFallback(pending.nextToken, fallbackInfo);
            pending.nextToken = 0;
          } else if (!pending.requestToken) {
            api.engine.resumeFailed(fallbackInfo);
          }
        }
        pending.cancel();
        if (owned) {
          session.clearActive();
          stopPartyPoll();
          api.diagnostics.tv2Finding(false);
          if (location.hash === hash) {
            const playing = takeUpAgain(pending.previousPlayback);
            // (asked for again from the start: there is no page of its own to leave, and Back would close what plays)
            if (playing?.hash === hash) lookTakenBack(playing);
            else goBack();
          }
        }
        if (pending.previousPlaybackId && !session.getActive()) {
          native.control?.({ cmd: "close", playbackId: pending.previousPlaybackId });
        }
      }
    }
  }

  const linkedTitleOf = (hash) => hash.split("?")[0].split("/").slice(5, 8).map((part) => {
    try { return decodeURIComponent(part); } catch (_) { return part; }
  });

  async function prepareHandoff(hash, pending, current, viewerAt) {
    coreProfile.look();
    const profilePromise = Promise.resolve().then(() => profileSettings());
    profilePromise.catch(() => {});
    const linked = await linkedStream(hash);
    if (!current()) return;
    // The next episode as it was prepared (next-prepared.js), if that still counts: the core's page isn't waited for
    const kept = pending.playNext?.prepared;
    const ahead = nextPrepared.stillUsable(kept, pending) ? kept : null;
    let state, stream, url, readyUrl = null, torrent = false;
    if (ahead) {
      silenceWebPlayer();
      state = ahead.state;
      stream = state.selected.stream;
      url = stream.url;
    } else {
      const linkedTitle = linkedTitleOf(hash);
      const readyWait = await waitForPlayerReady(hash, linked, linkedTitle, current, pending);
      if (!readyWait || !current()) return;
      state = readyWait.state;
      if (!selectsLinkedTitle(state?.selected, linkedTitle)) {
        pending.transient = true;
        toast("That episode didn't load. Try again.");
        return;
      }
      if (!state?.selected || !selectsLinkedStream(state.selected.stream, linked)) {
        pending.transient = true;
        toast("That stream didn't load. Try again.");
        return;
      }
      stream = state.selected.stream || {};
      const resolved = await resolveStreamUrl(hash, state, stream, linked, linkedTitle, pending, current, readyWait);
      if (!resolved || !current()) return;
      ({ state, url, readyUrl, torrent } = resolved);
    }

    const meta = state.metaItem && state.metaItem.type === "Ready" ? state.metaItem.content : (state.metaItem && state.metaItem.content) || {};
    const videoId = state.selected.streamRequest && state.selected.streamRequest.path && state.selected.streamRequest.path.id;
    const video = (meta.videos || []).find((v) => v.id === videoId);
    const lib = state.libraryItem && state.libraryItem.state;
    const resumeMs = lib && lib.video_id === videoId && Number(lib.timeOffset) >= 1000 ? Number(lib.timeOffset) : 0;
    const switched = pending.switched;
    const spare = session.takeSpareStart({ pending, videoId, viewer: pending.viewer });
    const startZero = session.shouldStartAtZero({ pending }) || spare?.ms === 0;
    const veraStart = switched && switched.ms >= 0 ? switched.ms : startZero ? 0 : spare?.ms ?? -1;
    // P4-1: never double-send proxyHeaders.request when playing via Core's streaming server proxy URL.
    const headers = (readyUrl && url === readyUrl && url !== stream.url)
      ? {}
      : ((stream.behaviorHints && stream.behaviorHints.proxyHeaders && stream.behaviorHints.proxyHeaders.request) || {});
    const episode = video && video.season != null ? `S${video.season} E${video.episode}${video.title || video.name ? ` · ${video.title || video.name}` : ""}` : "";

    const profile = await profilePromise;
    const subtitleLanguage = await startSubtitleLanguage(profile);
    if (!current()) return;
    // The subtitle menu ranks the viewer's subtitle language first even when subtitles don't start on their own;
    // "Off" starts every video without them (unless that show remembers them on), and "Only for foreign audio" leaves
    // it to the player, which knows the audio (SubtitleAutoSpec.lean).
    const {
      subtitleMenuLanguage: veraSubtitleMenuLanguage, subtitlesStartOff: veraSubtitlesStartOff,
      subtitlesForeign: veraSubtitlesForeign, subtitleLanguage2: veraSubtitleLanguage2,
    } = veraSubtitleStartOf(subtitlesMode(), profile);
    const veraOriginalSoon = veraSubtitlesForeign ? Promise.resolve().then(() => veraOriginalLanguage(meta, state)).catch(() => "") : null;
    const veraAudioSoon = Promise.resolve().then(() => veraAudio(meta, state, profile));
    veraAudioSoon.catch(() => {});
    const accentSoon = Promise.resolve().then(() => accentFor(meta));
    accentSoon.catch(() => {});
    const metaPath = state.selected.metaRequest && state.selected.metaRequest.path;
    const skipType = meta.type || (metaPath && metaPath.type);
    const skipMetaId = meta.id || (metaPath && metaPath.id);
    if (skipType && skipMetaId && api.viewer.isKids && api.viewer.isKids()) {
      const kidsOk = await api.viewer.kidsAllowed(skipType, skipMetaId);
      if (!current()) return;
      if (!kidsOk) {
        toast("This title isn't allowed on this Kids profile");
        return;
      }
    }
    const nativeSkips = !!(bridge && typeof bridge.veraNativeSkips === "function" && bridge.veraNativeSkips());
    const skipsWanted = !nativeSkips && !!(api.diagnostics.hasSkipSegments() && videoId);
    let skips = skipsWanted ? api.diagnostics.skipSegmentsCached(videoId) : [];
    const needAsyncSkips = skipsWanted && !Array.isArray(skips);
    if (!Array.isArray(skips)) skips = [];
    const tvPlayingPromise = (async () => {
      if (!PHONE && api.streams.hasTvPlaying()) {
        try { await api.streams.tvPlaying(videoId, hash, { state, automatic: !!switched?.retry || !!switched?.restarted, current }); }
        catch (err) { console.warn("[Vera] stream kept for next time", err); }
      }
    })();
    // (Addon subtitles are worth the wait only when they'd start: for a title made in another language, here.)
    // (Prepared ahead: the core has none for it yet. They follow as they come, into the player's standby slots, and the
    // player turns the wanted one on itself: SubtitleAutoSpec.lean)
    const subtitlesReady = async () => {
      if (ahead) return state;
      if (!veraSubtitlesForeign) return subtitlesSoon(state, subtitleLanguage, hash, 800);
      const until = Date.now() + 800;
      if (veraAudioKind(veraSubtitleMenuLanguage, "", await veraOriginalSoon) !== "foreign") return state;
      return subtitlesSoon(state, veraSubtitleMenuLanguage, hash, Math.max(1, until - Date.now()));
    };
    const [withSubtitles] = await Promise.all([
      subtitlesReady(),
      tvPlayingPromise,
    ]);
    if (!current()) return;
    const subCounts = {};
    const subtitles = await pickSubtitles([
      ...(stream.subtitles || []).map((s) => ({ ...s, source: "stream" })),
      ...(withSubtitles.subtitles || []).map((s) => ({ ...s, source: "addon" })),
    ], subtitleLanguage, veraSubtitleLanguage2, subCounts, profile);

    const { playback, nextHandoff } = await buildPlaybackPayload({
      hash, pending, state, stream, url, readyUrl, torrent, meta, videoId, episode,
      startZero, veraStart, resumeMs, headers, profile, subtitleLanguage, veraSubtitleLanguage2,
      veraSubtitleMenuLanguage, veraSubtitlesStartOff, veraSubtitlesForeign, veraOriginalSoon,
      subtitles, skips, accentSoon, veraAudioSoon, metaPath, skipType,
    });
    const destinations = [playback.url, playback.resolvedUrl].filter((target) => target && target !== stream.url);
    if (!current() || !(await mayStart(hash, pending, meta, destinations)) || !current()) return;
    if (playback.veraAdultAllowed && !api.streams.adultOn()) {
      pending.transient = true;
      pending.refused = "deny";
      return;
    }
    if (ahead && !nextPrepared.stillUsable(ahead, pending)) {
      // (Stremio's core or 18+ switched while it was put together: found and checked again the usual way)
      pending.playNext = { ...pending.playNext, prepared: null };
      return prepareHandoff(hash, pending, current, viewerAt);
    }
    // (another stream Vera tries by itself: PlaybackProgressSpec.lean, maySpare)
    if ((spare || switched?.automatic) && (navigator?.onLine === false || !mayWrite(pending))) return;

    if (pending.previousPlayback) under.set(nextHandoff, playingUnder(pending.previousPlayback));
    if (ahead) nextHandoff.coreLate = true;
    // (what the page took from the close to here, and whether it was prepared: VeraPlayTiming.kt)
    if (pending.playNext?.toldAt > 0) {
      playback.veraNextMs = Math.max(0, Date.now() - pending.playNext.toldAt);
      if (ahead) playback.veraNextPrepared = true;
    }
    session.promotePlaying(nextHandoff);
    diary.started(nextHandoff, state);
    pending.prepared = nextHandoff;
    tv.partyVideo = new NativeVideo(playback.playbackId, hash, videoId);
    resetPartySeen();
    note(`playing in dx.bi's player: ${describeStream(stream, url, torrent, headers)}${ahead ? ", prepared ahead" : ""}`);
    native.play(JSON.stringify(playback));
    pending.launched = true;
    if ((typeof __VERA_TARGET__ === "undefined" || __VERA_TARGET__ !== "desktop") && pending.resume) {
      api.resume.playing(videoId, hash, { state, playbackId: playback.playbackId, viewer: pending.viewer });
    }
    startPartyPoll();
    if (ahead) watchCore(nextHandoff);
    if (!playback.next) checkLateNext(nextHandoff, { poll: true });
    const stillPlaying = () => {
      const active = session.getActive();
      return !!(active && !active.veraClosed && active.playbackId === playback.playbackId && location.hash === hash && viewerAt() === pending.viewer);
    };
    attachLateEnrichment({
      playback, hash, videoId, viewer: pending.viewer, skipType, skipMetaId,
      nativeSkips, needAsyncSkips, subtitles, subtitleLanguage, veraSubtitleLanguage2, subCounts, stillPlaying,
      ...(ahead ? { subtitlesMs: 20000 } : {}),
    });
  }

  tv.onProgress = (timeMs, durationMs, paused, playbackId, creditsAtSec, seek = false) => {
    const active = session.getActive();
    if (!active || active.pending || !playbackId || active.playbackId !== playbackId ||
        active.hash !== location.hash || !mayWrite(active)) return;
    if (active.takenBack) {
      lookTakenBack(active);
      return;
    }
    if (typeof creditsAtSec === "boolean") { seek = creditsAtSec; creditsAtSec = 0; }
    const playingSince = active.playingSince || 0;
    const now = Date.now();
    if (!paused && playingSince && now - playingSince < 15000) {
      api.diagnostics.statsPlayed((now - playingSince) / 1000);
      active.veraPlayedMs = (active.veraPlayedMs || 0) + (now - playingSince);
      if (active.veraTarget === "Cast") active.veraTvMs = (active.veraTvMs || 0) + (now - playingSince);
    }
    active.playingSince = paused ? 0 : now;
    diary.progress(active, timeMs, durationMs, paused);
    silenceWebPlayer();
    if (active.coreLate) {
      watchCore(active);
      return;
    }
    const time = Math.max(0, Math.round(timeMs));
    const duration = Math.max(0, Math.round(durationMs));
    const isSeek = seek === true;
    const prev = active.veraLastTick || null;
    if (!prev) {
      // P2-2: initialize video_id via TimeChanged(0, duration) first; only emit Seek when time > 0 or explicit seek.
      dispatch({ action: "Player", args: { action: "TimeChanged", args: { time: 0, duration, device: "dxbi-tv" } } });
      if (time > 0 || isSeek) {
        dispatch({ action: "Player", args: { action: "Seek", args: { time, duration, device: "dxbi-tv" } } });
      }
      dispatch({ action: "Player", args: { action: "PausedChanged", args: { paused: !!paused } } });
    } else {
      const elapsed = Math.max(0, now - prev.at);
      const delta = time - prev.time;
      const jumped = isSeek || delta < 0 || delta > Math.max(15000, elapsed * 2);
      dispatch({ action: "Player", args: { action: jumped ? "Seek" : "TimeChanged", args: { time, duration, device: "dxbi-tv" } } });
      dispatch({ action: "Player", args: { action: "PausedChanged", args: { paused: !!paused } } });
    }
    active.veraLastTick = { time, at: now, paused: !!paused };
    const guestInParty = api.party.isGuest();
    const veraSaved = api.nextUp.savedNext(active.hash);
    if (!guestInParty && !active.hasNextSent) {
      checkLateNext(active, { poll: false });
    }
    // (a download plays next by itself on the phone, but no TV can play it)
    const savedNext = !!(veraSaved && veraSaved.link) && active.veraTarget !== "Cast";
    if (!guestInParty && !savedNext && (typeof navigator === "undefined" || navigator?.onLine !== false)) {
      const nextCardSec = Number.isFinite(active.nextCardMs) ? active.nextCardMs / 1000 : 50;
      api.nextUp.tick(PHONE, timeMs, durationMs, playbackId, Number(creditsAtSec) || 0, nextCardSec);
      nextPrepared.look(active);
    }
  };

  tv.playerClosed = () => {
    if (session.isRestoring()) return;
    const raw = native.takePendingClose();
    if (!raw) return;
    try {
      const c = JSON.parse(raw);
      const active = session.getActive();
      if (active && active.playbackId === c.playbackId) active.toldAt = Date.now();
      if (!PHONE && active && active.playbackId === c.playbackId) active.veraNativePlayedMs = c.veraNativePlayedMs;
      if (c.creditsAt > 0 && active && active.playbackId === c.playbackId) active.veraPlayerCreditsAt = c.creditsAt;
      if (active && active.playbackId === c.playbackId) active.veraAtZero = c.veraAtZero === true;
      if (active && active.playbackId === c.playbackId) active.veraHeard = typeof c.veraHeard === "string" ? c.veraHeard : "";
      const veraResumed = active?.playbackId === c.playbackId
        ? active.veraResume || session.takePendingResume(c.hash) || veraRestoreResume(active, c)
        : null;
      closeHandoff(c.timeMs, c.durationMs, c.ended, c.error, c.next, c.veraSwitch, veraResumed, c.hash, c.playbackId, c.veraFailed, c.veraRendered, c.veraLogCode, c.nextToken || 0, c.veraTarget, veraOfferOf(c), c.veraNativePlayedMs);
    } catch (err) {
      console.warn("[dx.bi TV] couldn't read how the player closed", err);
    }
  };

  tv.cancelNext = (tok) => {
    const t = Number(tok) || 0;
    const active = session.getActive();
    const request = active?.requestToken || active?.nextToken;
    const handoffMatch = !!(active && !active.veraClosed && request && (!t || request === t));
    const closingMatch = !!(active?.veraClosed && (!t || active.veraNextToken === t));
    if (closingMatch && active.savingClose) {
      session.markCalledOff(t);
      active.veraNextCancelled = true;
      return;
    }
    const sup = session.supersede(handoffMatch ? active.hash : "", t);
    const pendingMatch = sup.pendingMatch;
    const requestedHash = (sup.clearedLaunch && sup.clearedLaunch.hash) || (handoffMatch && active.hash) || "";
    if (pendingMatch || handoffMatch || closingMatch) {
      const cancelledHash = requestedHash || (closingMatch && active.hash) || "";
      if (handoffMatch || closingMatch) {
        active.stopSubs?.();
        active.veraNextCancelled = true;
        const previous = session.clearActive();
        stopPartyPoll();
        if (handoffMatch) {
          previous?.cancel?.();
          closeRoutePlayback(takeUpAgain(previous?.pending ? previous.previousPlayback : under.get(previous)) ? { ...previous, previousPlaybackId: "" } : previous);
        }
      }
      if (!PHONE) api.diagnostics.tv2Finding(false);
      if (cancelledHash && location.hash === cancelledHash) goBack();
    }
    if (t || requestedHash) api.viewer.calledOff(requestedHash, t);
  };

  // Vera: the page is at the player's address for a playback: one picked up after a restart, whose place is still being
  // told, or one that plays now. The engine then leaves the page there (engine-rpc.js go): closeHandoff goes back itself.
  let pickingUp = false;
  tv.holdsPage = () => pickingUp || (/^#\/player\//.test(location.hash) && session.getActive()?.hash === location.hash);
  // (also while it closes: its last tick would otherwise drop the next episode prepared for the TV)
  tv.activeTarget = () => session.getActive()?.veraTarget || "";

  // Vera: what plays goes on somewhere else: on a TV ("Cast"), or in the phone's player again ("")
  tv.playbackMoved = (playbackId, target) => {
    const active = session.getActive();
    if (active && playbackId && active.playbackId === playbackId) active.veraTarget = target || undefined;
  };

  // Vera: a cast from before the app was closed: the page takes it up as it does a playback it lost in a restart
  tv.restoreCastPlayback = () => { if (!session.isRestoring() && !session.getActive()) resumePlayback(); };

  tv.playerShown = (playbackId) => {
    const active = session.getActive();
    if (active?.playbackId !== playbackId) return;
    active.previousPlaybackId = "";
    under.delete(active);
    if (!PHONE) api.diagnostics.tv2Finding(false);
  };

  // Restore active/closed playback if Android restarted the WebView while a video played.
  async function resumePlayback() {
    let target = null;
    try {
      const active = native.activePlayback();
      const closed = active ? null : native.takePendingClose();
      const info = JSON.parse(active || closed || "null");
      if (info && /^#\/player\//.test(info.hash || "")) target = { info, closed };
    } catch (_) { /* nothing to pick up */ }
    if (!target) return;
    const { info, closed } = target;
    const { veraResume: veraCarried, ...veraInfo } = info;
    note(`[vera:resume] restore ${JSON.stringify({ id: String(info.videoId || "").slice(0, 60), resumed: !!veraCarried })}`);
    const restored = {
      ...veraInfo,
      hasNextSent: !!info.next,
      veraNext: info.veraNext?.length ? info.veraNext : (info.qualities || []).map((item) => item.link),
      ...(Array.isArray(info.veraMirrors) && info.veraMirrors.length ? { veraMirrors: info.veraMirrors.slice(0, 3) } : {}),
      veraTried: info.veraTried || [],
      started: Date.now(),
      resumed: true,
      veraResumeCarried: veraCarried && typeof veraCarried === "object" ? veraCarried : null,
    };
    session.beginRestoring(restored);
    coreProfile.look();
    pickingUp = true;
    if (location.hash !== info.hash) location.hash = info.hash;
    let told = null;
    try {
      // (15 s for the video to load, counted from when Stremio's core is there: a slow phone's page takes a while)
      for (let i = 0; i < 60 && location.hash === info.hash; i += core().getState ? 1 : 0) {
        const state = await playerState();
        const selected = state?.selected;
        if (PHONE && selected) break;
        if (!PHONE && selected?.stream && selected.streamRequest?.path?.id === info.videoId) {
          const current = () => session.isActive(restored) && location.hash === info.hash && veraViewerAt() === info.viewer;
          if (current()) {
            try { await api.streams.tvPlaying(info.videoId, info.hash, { state, automatic: true, current, refresh: false }); }
            catch (err) { console.warn("[Vera] restored stream kept for next time", err); }
          }
          break;
        }
        await new Promise((r) => setTimeout(r, 250));
      }
      silenceWebPlayer();
      session.finishRestoring();
      if (closed) {
        stopPartyPoll();
        told = closeHandoff(info.timeMs, info.durationMs, info.ended, info.error, info.next, info.veraSwitch, veraRestoreResume(restored, info), info.hash, info.playbackId, info.veraFailed, info.veraRendered, info.veraLogCode, info.nextToken || 0, info.veraTarget, veraOfferOf(info), info.veraNativePlayedMs);
      } else {
        tv.partyVideo = new NativeVideo(info.playbackId, info.hash, info.videoId);
        startPartyPoll();
        if (!PHONE && info.videoId) startTvSkipPoll({ playbackId: info.playbackId }, info.hash, info.videoId, info.viewer || "");
        if (!info.next && session.isActive(restored)) checkLateNext(restored, { poll: true });
        tv.playerClosed();
      }
    } finally {
      Promise.resolve(told).finally(() => { pickingUp = false; });
    }
  }

  function onRoute() {
    if (typeof onBeforeRoute === "function") onBeforeRoute();
    const pendingLaunch = session.peekLaunch();
    if (pendingLaunch && pendingLaunch.hash !== location.hash) discardNextRoute();
    if (tv.partyRouteRequest && tv.partyRouteRequest.hash !== location.hash) tv.partyRouteRequest = null;
    const active = session.getActive();
    if (/^#\/player\//.test(location.hash)) { silenceWebPlayer(); startHandoff(); }
    else if (active?.partyRoute?.hash !== location.hash &&
        !(active && typeof active.findingNext === "function" && active.findingNext(location.hash))) {
      const previous = session.clearActive();
      previous?.stopSubs?.();
      if (previous?.pending) previous.cancel?.();
      partyClosing(previous, "route left");
      closeRoutePlayback(previous);
      stopPartyPoll();
      if (previous && !PHONE) api.diagnostics.tv2Finding(false);
    }
    if (typeof onAfterRoute === "function") onAfterRoute();
  }

  const onMove = (event) => { if (!passOldPlayer(event)) onRoute(); };
  window.addEventListener("hashchange", onMove);
  window.addEventListener("popstate", onMove);

  return {
    onRoute,
    resumePlayback,
    session,
    plugin: api,
  };
}
  /* VERA:MODULE vera/core/credentials.js */
// The one list of Vera's credential settings. dxbi.plugin.js (cloudSync's vault, Share your setup, the problem log's
// scrubbing, the browser settings' password fields), vera/sync/vault.mjs and the sync Worker (vera/sync/worker.js,
// synced into tools/profile-sync/worker.js by vera/sync-modules.mjs) all read these. Add a new API-key setting here.

// The API keys someone types into Settings. They follow the account (SHARED_SETTINGS), encrypted with the account's
// recovery key once it has one (vault.mjs), and are scrubbed from every log entry and report.
const CREDENTIAL_KEYS = Object.freeze(["tmdbKey", "mdblistKey", "tvdbKey", "veraOpenRouterKey"]);

// The ones Share your setup may hand to another account: never the OpenRouter key, which costs its owner money.
const SHAREABLE_CREDENTIAL_KEYS = Object.freeze(CREDENTIAL_KEYS.filter((k) => k !== "veraOpenRouterKey"));

// Device-local secrets: never synced, always wiped when the Stremio account changes or signs out.
const LOCAL_SECRET_SETTINGS = Object.freeze(["veraBorrowedKey"]);
  /* VERA:MODULE vera/bridge/tv-shell.js */
// TV-only WebView shell (viewport, modals, settings sheet, server scanner UI, remote input lock, Back ladder).
// Excluded from the mobile bundle at the module-graph level (imported only by TV / universal entries).

const STYLE = `
    div[class*="web-update-banner-"] { display: none !important; }
    .dxtv-modal { position: fixed; inset: 0; z-index: 2147483600; display: flex; align-items: center; justify-content: center; background: rgba(0,0,0,.72); font-family: Inter, system-ui, sans-serif; }
    .dxtv-sheet { width: min(640px, 86vw); max-height: 84vh; overflow: auto; padding: 28px 30px; border-radius: 14px; background: #1c1c1c; color: #fff; box-shadow: 0 24px 80px rgba(0,0,0,.6); }
    .dxtv-sheet h2 { margin: 0 0 10px; font-size: 24px; font-weight: 700; }
    .dxtv-sheet p { margin: 0 0 18px; color: #c8c8c8; font-size: 16px; line-height: 1.5; white-space: pre-line; }
    .dxtv-sheet input:is([type=text], [type=password]) { width: 100%; box-sizing: border-box; margin: 0 0 18px; padding: 12px 14px; border: 2px solid #444; border-radius: 8px; background: #111; color: #fff; font-size: 17px; }
    .dxtv-sheet input:is([type=text], [type=password]):focus { border-color: #fff; outline: none; }
    .dxtv-buttons { display: flex; flex-wrap: wrap; gap: 12px; justify-content: flex-end; }
    .dxtv-btn { padding: 11px 22px; border: 0; border-radius: 8px; background: rgba(255,255,255,.14); color: #fff; font: 600 16px Inter, system-ui, sans-serif; cursor: pointer; transition: transform .15s, background-color .15s; }
    .dxtv-btn:focus { outline: none; background: #fff; color: #000; transform: scale(1.06); }
    .dxtv-row { display: flex; align-items: center; justify-content: space-between; gap: 18px; width: 100%; margin: 0 0 8px; padding: 14px 16px; border: 0; border-radius: 10px; background: rgba(255,255,255,.06); color: #fff; text-align: left; font: 500 16px Inter, system-ui, sans-serif; cursor: pointer; }
    .dxtv-group { margin: 22px 0 8px; font-size: 13px; font-weight: 700; letter-spacing: .08em; text-transform: uppercase; color: #8d8d96; }
    .dxtv-sheet h2 + .dxtv-group { margin-top: 6px; }
    .dxtv-row:focus { outline: none; background: rgba(255,255,255,.18); transform: scale(1.015); }
    .dxtv-row small { display: block; margin-top: 4px; color: #9a9a9a; font-size: 13px; line-height: 1.4; }
    .dxtv-row b { flex: none; color: #e50914; font-weight: 700; }
    .dxtv-settings-entry { margin: 0 0 24px; }
    .dxtv-qr { display: block; width: 220px; height: 220px; margin: 0 auto 18px; border-radius: 8px; background: #fff; }
    /* No streaming server runs on the TV itself (debrid streams don't need one): no nagging bar */
    [class*="board-warning-container"] { display: none !important; }
    .dxtv-toast { position: fixed; left: 50%; bottom: 48px; z-index: 2147483600; transform: translateX(-50%); padding: 14px 22px; border-radius: 10px; background: rgba(20,20,20,.94); color: #fff; font: 500 16px Inter, system-ui, sans-serif; box-shadow: 0 10px 40px rgba(0,0,0,.5); }
  `;

const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

function createTvShell({
  isPhone: PHONE = false,
  native,
  core,
  tv,
  getPluginHost,
  win: window = globalThis,
  doc: document = globalThis.document,
} = {}) {
  const forDevice = (text) => forDeviceText(text, PHONE);

  function installViewport() {
    const upright = () => PHONE && window.screen && window.screen.height > window.screen.width;
    let VIEWPORT = "width=1280, user-scalable=no";
    const fitViewport = () => {
      VIEWPORT = PHONE ? "width=device-width, initial-scale=1, user-scalable=no" : "width=1280, user-scalable=no";
      document.documentElement.classList.toggle("dx-phone", PHONE);
      document.documentElement.classList.toggle("dx-upright", upright());
      let meta = document.querySelector('meta[name="viewport"]');
      if (!meta) {
        if (!document.head) return;
        meta = document.createElement("meta");
        meta.name = "viewport";
        document.head.append(meta);
      }
      if (meta.content !== VIEWPORT) meta.content = VIEWPORT;
    };
    const viewportWatch = new MutationObserver(() => {
      fitViewport();
      if (!document.head) return;
      viewportWatch.disconnect();
      new MutationObserver(fitViewport).observe(document.head, { childList: true });
    });
    if (document.head) new MutationObserver(fitViewport).observe(document.head, { childList: true });
    else viewportWatch.observe(document.documentElement, { childList: true, subtree: true });
    fitViewport();
    if (PHONE) window.addEventListener("resize", () => fitViewport());
  }

  function ensureStyle() {
    if (document.getElementById("dxtv-style")) return;
    const style = document.createElement("style");
    style.id = "dxtv-style";
    style.textContent = STYLE;
    (document.head || document.documentElement).append(style);
  }

  let openModal = null;

  function closeModal() {
    if (openModal) openModal.dismiss();
  }

  function closeOwnedModal(owner) {
    if (openModal?.owner === owner) closeModal();
  }

  // secret: the typed value is dots until Show is pressed (a TV is read by the whole room)
  async function dialog({ title, message, buttons, input, secret, qr, inputHint, reportPreview, owner, current }) {
    message = forDevice(message);
    ensureStyle();
    closeModal();
    while ((!current || current()) && document.querySelector('[class*="modal-container"]')) await new Promise((r) => setTimeout(r, 400));
    if (current && !current()) return -1;
    const before = document.activeElement;
    return new Promise((resolve) => {
      const el = document.createElement("div");
      el.className = "dxtv-modal";
      el.innerHTML = `<div class="dxtv-sheet" role="dialog">
        <h2>${esc(title)}</h2>${message ? `<p>${esc(String(message).replace(/<[^>]+>/g, ""))}</p>` : ""}
        ${qr ? `<svg class="dxtv-qr" viewBox="-4 -4 37 37" aria-hidden="true"><path d="${qr}"/></svg>` : ""}
        ${input != null ? `<input type="${secret ? "password" : "text"}" value="${esc(input)}">` : ""}
        ${inputHint ? `<p>${esc(inputHint)}</p>` : ""}
        ${reportPreview ? `<p style="white-space:pre-wrap;overflow-wrap:anywhere;max-height:8em;overflow:auto" tabindex="0">Note to send: ${esc(reportPreview.note || "(empty)")}</p>
        <p style="white-space:pre-wrap;overflow-wrap:anywhere;max-height:10em;overflow:auto" tabindex="0">Also sent: ${esc(reportPreview.context)}</p>` : ""}
        <div class="dxtv-buttons">${buttons.map((b, i) => `<button class="dxtv-btn" data-i="${i}">${esc(b)}</button>`).join("")}${input != null && secret ? `<button class="dxtv-btn" data-reveal>Show</button>` : ""}</div>
      </div>`;
      const field = el.querySelector("input");
      const finish = (i) => {
        const had = el.contains(document.activeElement);
        el.remove();
        if (openModal && openModal.el === el) openModal = null;
        if (had && before && before !== document.body && before.isConnected) before.focus({ preventScroll: true });
        resolve(input != null ? { button: i, value: field ? field.value : "" } : i);
      };
      el.addEventListener("click", (e) => {
        const reveal = e.target.closest("[data-reveal]");
        if (reveal) {
          const hidden = field.type === "password";
          field.type = hidden ? "text" : "password";
          reveal.textContent = hidden ? "Hide" : "Show";
          return;
        }
        const b = e.target.closest("[data-i]");
        if (b) finish(Number(b.dataset.i));
      });
      document.body.append(el);
      openModal = { el, owner, dismiss: () => finish(-1) };
      const first = field || el.querySelector(".dxtv-btn");
      first.focus();
      for (const ms of [150, 450]) setTimeout(() => { if (el.isConnected && !el.contains(document.activeElement)) first.focus(); }, ms);
    });
  }

  function toast(text, ms = 4500) {
    if (window.__dxbiEngine && native.toast) { native.toast(text); return; }
    ensureStyle();
    document.querySelectorAll(".dxtv-toast").forEach((n) => n.remove());
    const el = document.createElement("div");
    el.className = "dxtv-toast";
    el.textContent = text;
    document.body.append(el);
    setTimeout(() => el.remove(), ms);
  }

  // Streaming server discovery modal
  let serversWaiting = null;
  tv.serversFound = (urls) => {
    if (serversWaiting) serversWaiting(Array.isArray(urls) ? urls : []);
    serversWaiting = null;
  };
  const scanForServers = () => new Promise((resolve) => {
    serversWaiting = resolve;
    setTimeout(() => { if (serversWaiting === resolve) tv.serversFound([]); }, 25000);
    native.findServers();
  });

  async function useServer(url) {
    const { getState, dispatch } = core();
    if (!getState || !dispatch) return false;
    const ctx = await getState("ctx");
    const known = ((ctx && ctx.streamingServerUrls) || []).some((s) => (s && s.url ? s.url : s) === url);
    if (!known) dispatch({ action: "Ctx", args: { action: "AddServerUrl", args: url } });
    dispatch({ action: "Ctx", args: { action: "UpdateSettings", args: { ...ctx.profile.settings, streamingServerUrl: url } } });
    return true;
  }

  const serverName = (url) => (/\/\/127\.0\.0\.1:/.test(url) ? "This TV (Stremio's app)" : url.replace(/^http:\/\/|\/$/g, ""));

  async function findServer(playHere) {
    for (;;) {
      toast("Looking for Vera on your network…", 6000);
      const urls = await scanForServers();
      document.querySelectorAll(".dxtv-toast").forEach((n) => n.remove());
      if (!urls.length) {
        const again = await dialog({
          title: "No streaming server found",
          message: "Open Vera or Stremio on a computer connected to the same network as this TV, leave it running, then try again. On Windows, it also has to be allowed through the firewall on private networks.\n\nDebrid streams play without a streaming server.",
          buttons: playHere ? ["Try again", "Play it on this TV", "Close"] : ["Try again", "Close"],
        });
        if (again === 0) continue;
        if (playHere && again === 1) playHere();
        return false;
      }
      const pick = await dialog({
        title: urls.length === 1 ? "Streaming server found" : "Streaming servers found",
        message: "Torrents will play through the one you pick. Keep it running while you watch.",
        buttons: [...urls.map(serverName), "Cancel"],
      });
      if (pick < 0 || pick >= urls.length) return false;
      const ok = await useServer(urls[pick]);
      toast(ok ? `Using the streaming server at ${serverName(urls[pick])}` : "Couldn't change the streaming server. Try again from Settings.", 5000);
      return ok;
    }
  }

  const reportProblem = (tv.reportProblem = async () => {
    const dx = window.__dxbi;
    if (!dx || !dx.report) { toast("Vera hasn't finished loading yet. Try again in a moment."); return; }
    const r = await dialog({
      title: "Report a problem",
      message: "What went wrong, and what were you doing?",
      buttons: ["Preview", "Cancel"],
      input: "",
      inputHint: "Don't include passwords or keys. Sent to your configured sync server if remote logging is enabled.",
    });
    if (!r || r.button !== 0) return;
    let note = r.value || "";
    let draftId = "";
    for (;;) {
      const preview = await dx.report.preview(note, draftId).catch((err) => ({ failed: err?.message || "Couldn't collect the report's details." }));
      if (preview.failed) { toast(preview.failed, 6000); return; }
      draftId = preview.draftId;
      const choice = await dialog({
        title: "Preview report",
        reportPreview: preview,
        buttons: ["Send report", "Edit note", "Cancel"],
      });
      if (choice === 1) {
        const again = await dialog({ title: "Report a problem", message: "What went wrong, and what were you doing?", buttons: ["Preview", "Cancel"], input: note, inputHint: "Don't include passwords or keys. Sent to your configured sync server if remote logging is enabled." });
        if (!again || again.button !== 0) return;
        note = again.value || "";
        continue;
      }
      if (choice !== 0) return;
      break;
    }
    toast("Sending…", 8000);
    try {
      const code = await dx.report.send(note, draftId);
      document.querySelectorAll(".dxtv-toast").forEach((n) => n.remove());
      await dialog({ title: "Report sent", message: `Thanks! Your report code is ${code}.\nSent to your configured sync server with the details of what happened.`, buttons: ["OK"] });
    } catch (err) {
      document.querySelectorAll(".dxtv-toast").forEach((n) => n.remove());
      await dialog({ title: "Couldn't send the report", message: (err && err.message) || "Try again in a moment.", buttons: ["OK"] });
    }
  });

  function settingsSheet() {
    const pluginHost = getPluginHost();
    const schema = (pluginHost.schemas[PLUGIN_KEY] || [])
      .filter((o) => !DESKTOP_ONLY_SETTINGS.has(o.key) && !(PHONE && o.key === "focusColour"))
      .map((o) => ({ ...o, label: forDevice(o.label), description: forDevice(o.description) }));
    ensureStyle();
    closeModal();
    const el = document.createElement("div");
    el.className = "dxtv-modal";
    const values = () => pluginHost.readSettings(PLUGIN_KEY);
    const shown = (o, v) => {
      if (o.type === "toggle") return v ? "On" : "Off";
      if (o.type === "select") return ((o.options || []).find((x) => x.value === v) || {}).label || v;
      const from = window.__dxbi?.keySharedBy(o.key);
      return from ? "Shared by " + from : v ? "Set" : "Not set";
    };
    const render = (focusKey) => {
      const current = values();
      el.innerHTML = `<div class="dxtv-sheet" role="dialog"><h2>Vera settings</h2>
        ${schema.map((o, i) => {
          const v = current[o.key] === undefined ? o.defaultValue : current[o.key];
          const heading = o.group && o.group !== (schema[i - 1] || {}).group ? `<h3 class="dxtv-group">${esc(o.group)}</h3>` : "";
          const homeRowsBtn = !PHONE && o.key === "myList"
            ? `<button class="dxtv-row" data-action="home-rows"><span>Home rows<small>Move, hide or rename Home's rows, whichever addon they come from</small></span><b>Open</b></button>`
            : "";
          return `${heading}${homeRowsBtn}<button class="dxtv-row" data-key="${esc(o.key)}"><span>${esc(o.label)}${o.description ? `<small>${esc(o.description)}</small>` : ""}</span><b>${esc(shown(o, v))}</b></button>`;
        }).join("")}
        <div class="dxtv-buttons"><button class="dxtv-btn" data-close>Done</button></div></div>`;
      const target = (focusKey && el.querySelector(`[data-key="${CSS.escape(focusKey)}"]`)) || el.querySelector(".dxtv-row, .dxtv-btn");
      if (target) target.focus();
    };
    el.addEventListener("click", async (e) => {
      if (e.target.closest("[data-close]")) { closeModal(); return; }
      const actionRow = e.target.closest("[data-action]");
      if (actionRow) {
        if (actionRow.dataset.action === "home-rows") {
          el.style.display = "none";
          openModal = null;
          let restored = false;
          const restoreSettingsSheet = () => {
            if (restored) return;
            restored = true;
            if (!el.isConnected) return;
            el.style.display = "";
            openModal = { el, dismiss: () => { el.remove(); openModal = null; } };
            const target = el.querySelector('[data-action="home-rows"]') || el.querySelector(".dxtv-row, .dxtv-btn");
            if (target) target.focus();
          };
          const homeLayoutApi = window.__dxbi?.homeLayout;
          if (homeLayoutApi && typeof homeLayoutApi.open === "function") {
            Promise.resolve(homeLayoutApi.open({ onClose: restoreSettingsSheet, anchorEl: actionRow })).catch(() => restoreSettingsSheet());
          } else {
            restoreSettingsSheet();
          }
        }
        return;
      }
      const row = e.target.closest("[data-key]");
      if (!row) return;
      const o = schema.find((x) => x.key === row.dataset.key);
      const current = values();
      const v = current[o.key] === undefined ? o.defaultValue : current[o.key];
      if (o.type === "toggle") {
        await pluginHost.api.saveSetting(PLUGIN_KEY, o.key, !v);
      } else if (o.type === "select") {
        const options = o.options || [];
        const next = options[(options.findIndex((x) => x.value === v) + 1) % options.length];
        if (next) await pluginHost.api.saveSetting(PLUGIN_KEY, o.key, next.value);
      } else {
        el.style.display = "none";
        openModal = null;
        const r = await dialog({ title: o.label, message: o.description || "", buttons: ["Save", "Cancel"], input: v || "", secret: CREDENTIAL_KEYS.includes(o.key) });
        el.style.display = "";
        openModal = { el, dismiss: () => { el.remove(); openModal = null; } };
        if (r && r.button === 0) await pluginHost.api.saveSetting(PLUGIN_KEY, o.key, r.value.trim());
      }
      render(o.key);
    });
    document.body.append(el);
    openModal = { el, dismiss: () => { el.remove(); openModal = null; } };
    render();
  }

  function ensureSettingsEntry() {
    if (!/^#\/settings/.test(window.location.hash)) return;
    const shortcuts = document.querySelector('[class*="settings-container"] [data-section="shortcuts"], [class*="settings-content"] [data-section="shortcuts"]');
    if (shortcuts && !shortcuts.parentElement.querySelector(".dxtv-side")) {
      const side = document.createElement("div");
      side.className = `${shortcuts.className} dxtv-side`;
      side.tabIndex = 0;
      side.title = "Vera";
      side.textContent = "Vera";
      side.addEventListener("click", settingsSheet);
      side.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " " || e.keyCode === 23) { e.preventDefault(); settingsSheet(); } });
      shortcuts.after(side);
    } else if (!shortcuts) {
      const navMenu = document.querySelector('[class*="settings-content"] nav[class*="menu-"]');
      if (navMenu && !navMenu.querySelector(".dxtv-side")) {
        const sampleItem = navMenu.querySelector('a[class*="item-"]');
        const sampleGroup = navMenu.querySelector('[class*="group-"]');
        const side = document.createElement("div");
        side.className = `${sampleItem ? sampleItem.className.replace(/\bselected-\S+/g, "").trim() : "dxtv-row"} dxtv-side`;
        side.setAttribute("role", "button");
        side.tabIndex = 0;
        side.title = "Vera settings";
        side.innerHTML = `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="flex:none"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.01a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.01a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg><div class="${(sampleItem && sampleItem.querySelector('[class*="item-label"]') || {}).className || ""}">Vera settings</div>`;
        side.addEventListener("click", (e) => { e.preventDefault(); e.stopPropagation(); settingsSheet(); });
        side.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " " || e.keyCode === 23) { e.preventDefault(); e.stopPropagation(); settingsSheet(); } });
        if (sampleGroup && sampleGroup.parentElement === navMenu) sampleGroup.prepend(side);
        else navMenu.append(side);
      }
    }
    const oldContent = document.querySelector('[class*="settings-content"] [class*="sections-container"]');
    const newPage = !oldContent ? document.querySelector('[class*="settings-content"] [class*="pane-"] [class*="page-"]') : null;
    const content = oldContent || newPage;
    if (!content || content.querySelector(".dxtv-settings-entry")) return;
    ensureStyle();
    const entry = document.createElement("button");
    entry.className = "dxtv-row dxtv-settings-entry";
    entry.innerHTML = `<span>Vera settings<small>Look, Home rows, previews, trailers, reviews, sounds and more</small></span><b>Open</b>`;
    entry.addEventListener("click", settingsSheet);
    const problem = document.createElement("button");
    problem.className = "dxtv-row dxtv-settings-entry";
    problem.innerHTML = `<span>Report a problem<small>Send a note and recent errors to your configured sync server</small></span><b>Report</b>`;
    problem.addEventListener("click", reportProblem);
    const server = document.createElement("button");
    server.className = "dxtv-row dxtv-settings-entry";
    server.innerHTML = forDevice(`<span>Streaming server for torrents<small>Torrents play through Vera running on a computer on your network, or on this TV if you switch on Play torrents on this TV (Vera settings). Debrid streams don't need either</small></span><b>Find</b>`);
    server.addEventListener("click", () => findServer());
    const who = document.createElement("button");
    who.className = "dxtv-row dxtv-settings-entry";
    who.innerHTML = `<span>Who's watching?<small>Add viewers and switch between them. Each viewer has their own library and Continue Watching</small></span><b>Open</b>`;
    who.addEventListener("click", () => { if (window.__dxbi && window.__dxbi.whoIsWatching) window.__dxbi.whoIsWatching.open(); });
    const layout = document.createElement("button");
    layout.className = "dxtv-row dxtv-settings-entry";
    layout.innerHTML = `<span>Customise Home<small>Move, hide or rename Home's rows, whichever addon they come from</small></span><b>Open</b>`;
    layout.addEventListener("click", () => { if (window.__dxbi && window.__dxbi.homeLayout) window.__dxbi.homeLayout.open(); });
    if (newPage) {
      const head = newPage.querySelector('[class*="head-"]');
      if (head && head.parentElement === newPage) head.after(entry, who, layout, server, problem);
      else newPage.prepend(entry, who, layout, server, problem);
    } else {
      content.prepend(entry, who, layout, server, problem);
    }
  }

  function installRemoteInputLock() {
    const typable = (t) => t && t.tagName === "INPUT" && !/^(checkbox|radio|button|submit|reset|color|file|range|hidden)$/.test(t.type);
    let lastTouch = 0;
    window.addEventListener("pointerdown", () => { lastTouch = Date.now(); }, true);
    window.addEventListener("focusin", (e) => {
      const t = e.target;
      if (!typable(t) || t.readOnly || t.dataset.dxtvTyping || t.closest(".dxtv-modal")) return;
      if (Date.now() - lastTouch < 1000) return;
      t.readOnly = true;
      t.dataset.dxtvLocked = "1";
    }, true);
    window.addEventListener("focusout", (e) => {
      const t = e.target;
      if (!t || !t.dataset) return;
      if (t.dataset.dxtvLocked) {
        t.readOnly = false;
        delete t.dataset.dxtvLocked;
      }
      delete t.dataset.dxtvTyping;
    }, true);
    window.addEventListener("keydown", (e) => {
      const t = e.target;
      if (e.key !== "Enter" || !typable(t) || !t.dataset.dxtvLocked) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      t.blur();
      t.dataset.dxtvTyping = "1";
      t.focus();
      t.click();
    }, true);
  }

  let searchWatch = 0;
  function resultsFirst() {
    clearInterval(searchWatch);
    const since = Date.now();
    searchWatch = setInterval(() => {
      if (!/^#\/search\?search=./.test(window.location.hash) || Date.now() - since > 4000) {
        clearInterval(searchWatch);
        return;
      }
      const field = document.activeElement;
      const first = document.querySelector('#app [class*="search-content"] [class*="meta-item-container"] a[href], #app [class*="search-content"] [class*="meta-item-container"] [tabindex]');
      if (field && field.tagName === "INPUT") field.blur();
      if (first) {
        first.focus({ preventScroll: true });
        clearInterval(searchWatch);
      }
    }, 100);
  }

  // The remote's Back button: closes what's open, otherwise goes back a screen.
  const back = (tv.back = () => {
    if (openModal) { closeModal(); return true; }
    if (window.__dxbi && typeof window.__dxbi.veraTv2HasModal === "function" && window.__dxbi.veraTv2HasModal() && typeof window.__dxbi.veraTv2Back === "function" && window.__dxbi.veraTv2Back()) return true;
    if (window.__dxbi && typeof window.__dxbi.closeTrailer === "function" && window.__dxbi.closeTrailer()) return true;
    const sheet = document.querySelector(".dxe-modal");
    if (sheet) {
      const close = sheet.querySelector("[data-act=close]");
      if (close) close.click(); else sheet.remove();
      return true;
    }
    if (window.__dxbi && typeof window.__dxbi.closeParty === "function" && window.__dxbi.closeParty()) return true;
    if (window.__dxbi && typeof window.__dxbi.closePreview === "function" && window.__dxbi.closePreview()) return true;
    const who = window.__dxbi && window.__dxbi.whoIsWatching;
    if (who && who.el) { who.back(); return true; }
    // (not one on the page underneath, which Stremio keeps in the document, hidden)
    const stremioModal = [...document.querySelectorAll('[class*="modal-container"]')].find((el) => el.getClientRects().length);
    if (stremioModal) {
      const close = stremioModal.querySelector('[class*="close-button"]');
      if (close) { close.click(); return true; }
    }
    if (window.__dxbi && typeof window.__dxbi.veraTv2Back === "function" && window.__dxbi.veraTv2Back()) return true;
    const menu = document.querySelector('[class*="menu-container"][class*="open"], [class*="popup-menu-container"], [class*="menu-container"][class*="menu-direction"]');
    if (menu) {
      const toggle = menu.parentElement;
      document.body.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
      setTimeout(() => { if (toggle && toggle.isConnected) toggle.focus({ preventScroll: true }); }, 60);
      return true;
    }
    const route = (window.location.hash || "#/").replace(/^#\/?/, "").split(/[/?]/)[0];
    if (!route || route === "board") return false;
    if (tv.goBack) tv.goBack();
    else window.history.back();
    return true;
  });

  function startShell() {
    ensureStyle();
    new MutationObserver(ensureSettingsEntry).observe(document.body, { childList: true, subtree: true });
  }

  return {
    installViewport,
    ensureStyle,
    dialog,
    closeModal,
    closeOwnedModal,
    toast,
    findServer,
    reportProblem,
    settingsSheet,
    ensureSettingsEntry,
    installRemoteInputLock,
    resultsFirst,
    back,
    startShell,
  };
}
  /* VERA:MODULE vera/bridge/bootstrap.js */
// Unified bootstrap for dxbi-tv.js across Android TV, Android Phone, and iOS.
// Composes host adapter, core event hub, plugin loader, optional TV shell, and playback handoff,
// publishing both the unified window.__veraBridge handle and backwards-compatible window.__dxbiTv.

function bootBridgeRuntime({
  token,
  target = "universal",
  createShell = null,
  includePhoneSettings = true,
  win: window = globalThis,
  doc: document = globalThis.document,
} = {}) {
  if (window.__dxbiTv) return null;
  const host = createHostAdapter(window.DxbiTV, token);
  if (!host) return null;

  const { native, capabilities, callbacks } = host;
  const PHONE = capabilities.phone;
  const tv = (window.__dxbiTv = {});

  tv.torrentAnswer = callbacks.torrentAnswer;
  tv.onVoiceResult = callbacks.onVoiceResult;
  tv.veraVoiceSearch = host.voiceSearch;
  tv.probeDone = callbacks.probeDone;
  tv.veraProbeStream = host.probeStream;
  tv.probeStream = host.probeStream;
  tv.fetchDone = callbacks.fetchDone;
  tv.veraFetch = host.nativeFetch;
  tv.deviceInfo = () => native.deviceInfo();
  tv.veraNetBudget = () => native.veraNetBudget();
  tv.utcOffset = () => native.utcOffset();
  tv.rankSearch = host.rankSearch;
  tv.phone = PHONE;
  tv.torrentDownloads = capabilities.torrentDownloads;

  window.__veraLogApp ||= PHONE ? "Android phone" : "Android TV";
  window.__veraPendingProblems = (account) => {
    const raw = native.veraPendingProblems(account);
    if (!raw) return;
    const queued = [];
    for (const entry of JSON.parse(raw)) {
      // (REV 189: and the app version it happened on, so a problem staged before an update is counted against it)
      const { kind, code, at, firstAt, count, error, errorCode, id, traits, streamKind, attempt, title, position, length, where, stats, version } = entry;
      if (window.veraLog?.add(kind, code, { ...(stats && typeof stats === "object" ? stats : {}), at, firstAt, count, error, errorCode, traits, streamKind, attempt, title, position, length, where, profile: "", nativeId: id, version })) {
        queued.push(id);
      }
    }
    native.veraProblemsQueued(account, queued);
  };
  window.__veraProblemAccount = (account) => native.veraProblemAccount(account);

  // (before the wrap below, so the page it tells is the entry as Stremio's router reads it)
  keepNewestPage(document, window.location);
  markEpisodePages(window);

  // Stremio's router changes the address with pushState, which fires no event: dx.bi listens for hashchange
  if (window.history) {
    for (const method of ["pushState", "replaceState"]) {
      const original = window.history[method];
      if (typeof original === "function") {
        window.history[method] = function (...args) {
          const result = original.apply(this, args);
          window.dispatchEvent(new Event("hashchange"));
          return result;
        };
      }
    }
  }

  // Track B (W-3): tell Oldales/stremio-video to use NativeVideo + withVideoParams directly
  // instead of initializing a hidden HTMLVideo element on Android TV / Phone / iOS.
  window.__veraNativePlayer = true;

  const hub = createCoreHub(window);

  let pluginHost = null;
  const shell = createShell
    ? createShell({
        isPhone: PHONE,
        native,
        core: hub.core,
        tv,
        getPluginHost: () => pluginHost,
        win: window,
        doc: document,
      })
    : null;

  if (shell) {
    shell.installViewport();
    shell.installRemoteInputLock();
    tv.back = shell.back;
  } else {
    tv.back = () => false;
  }

  pluginHost = createPluginHost({
    native,
    voiceSearch: host.voiceSearch,
    showAlert: shell
      ? (type, title, message, buttons) => shell.dialog({ title, message, buttons: buttons && buttons.length ? buttons : ["OK"] })
      : () => Promise.resolve(-1),
    showPrompt: shell
      ? (plugin, title, message, defaultValue) => shell.dialog({ title, message, buttons: ["OK", "Cancel"], input: defaultValue == null ? "" : String(defaultValue) })
          .then((r) => (r && r.button === 0 ? r.value : null))
      : () => Promise.resolve(null),
    isPhone: PHONE,
    win: window,
    doc: document,
  });

  if (includePhoneSettings) {
    tv.settings = pluginHost.listPhoneSettings;
    tv.saveSetting = pluginHost.savePhoneSetting;
  }

  const toast = shell
    ? shell.toast
    : (text) => {
        if (window.__dxbiEngine && native.toast) native.toast(text);
      };

  const playback = createPlaybackHandoff({
    host,
    hub,
    tv,
    readSettings: pluginHost.readSettings,
    dialog: shell ? shell.dialog : async () => -1,
    toast,
    findServer: shell ? shell.findServer : async () => false,
    closeOwnedModal: shell ? shell.closeOwnedModal : () => {},
    onBeforeRoute: () => { if (shell) shell.ensureSettingsEntry(); },
    onAfterRoute: () => {
      if (shell && /^#\/search\?search=./.test(window.location.hash) && document.activeElement && document.activeElement.tagName !== "INPUT") {
        shell.resultsFirst();
      }
    },
    win: window,
  });

  // Publish only the narrow, non-privileged public bridge handle on window.
  // Token-bound host/native closures, raw DxbiTV, core hub, and playback internals stay closure-private.
  const bridgeHandle = Object.assign(window.__veraBridge || {}, {
    version: BRIDGE_VERSION,
    target,
    capabilities,
    tv,
    coreReady: hub.coreReady,
    resumeSync: hub.safeResumeSync,
  });
  window.__veraBridge = bridgeHandle;
  window.__veraResumeSync = hub.safeResumeSync;

  let started = false;
  const start = () => {
    if (started) return;
    started = true;
    if (shell) shell.startShell();
    pluginHost.loadPlugin(() => {
      playback.resumePlayback();
      playback.onRoute();
    });
  };

  if (document.readyState === "complete" || document.readyState === "interactive") start();
  else {
    document.addEventListener("DOMContentLoaded", start, { once: true });
    window.addEventListener("load", start, { once: true });
  }

  return {
    bridge: bridgeHandle,
    host,
    core: hub,
    tv,
    playback,
  };
}
  /* VERA:MODULE vera/bridge/entries/universal-tv.js */
// dx.bi TV — Copyright (C) 2026 dx.bi. GNU General Public License, version 3 or later (see LICENSE).
// Universal entry used to generate tv/app/src/main/assets/dxbi-tv.js (keeps target-conditional branches for direct inspection/tests).

bootBridgeRuntime({
  token: "__DXBI_TV_TOKEN__",
  target: typeof __VERA_TARGET__ !== "undefined" ? __VERA_TARGET__ : "universal",
  createShell: typeof __VERA_TARGET__ === "undefined" || __VERA_TARGET__ !== "mobile" ? createTvShell : null,
  includePhoneSettings: typeof __VERA_TARGET__ === "undefined" || __VERA_TARGET__ !== "tv",
});
})();
