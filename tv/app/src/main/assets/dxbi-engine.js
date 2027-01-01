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
  /* VERA:MODULE vera/bridge/views.js */
// Pure Stremio state projection views for native phone/iOS screens.
// Zero DOM access, zero implicit globals: all Kids/viewer/nextUp rules are injected at the seam.

const VERA_ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: "\u00a0" };

const loadable = (l) => (!l ? "None" : l.type);

/** Text that an addon sent with HTML entities ("A&apos;zion"), decoded to plain text. */
const veraText = (s) => (
  typeof s !== "string" || !s.includes("&")
    ? s
    : s.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi, (all, e) => {
        const k = e.toLowerCase();
        if (k[0] !== "#") return VERA_ENTITIES[k] || all;
        const n = k[1] === "x" ? parseInt(k.slice(2), 16) : parseInt(k.slice(1), 10);
        return n > 0 && n < 0x110000 ? String.fromCodePoint(n) : all;
      })
);

const linksOf = (links, category) => (
  (links || []).filter((l) => l.category === category).map((l) => veraText(l.name))
);

/** The first argument that is a non-negative integer (0 counts: specials), else null. */
const epNum = (...xs) => {
  for (const x of xs) {
    const n = typeof x === "string" ? (x.trim() ? Number(x) : NaN) : x;
    if (Number.isInteger(n) && n >= 0) return n;
  }
  return null;
};

const imdbOf = (links) => {
  const l = (links || []).find((x) => x.category === "imdb");
  return l ? l.name : null;
};

// Vera (REV 140): Stremio's core marks the episode Continue Watching moves on to with a 1 ms place in it
// (its "up next" mark: library_item.rs advance_to_video, and the player's load of another episode), never a start:
// a place under a second (a progress under 0.01%, Stremio's in percent) is none.
const veraPlace = (ms) => (Number(ms) >= 1000 ? Number(ms) : 0);
const veraProgress = (p) => (Number(p) >= 0.01 ? Number(p) : 0);

/**
 * Where Play and Resume start. A finished episode (90%+ or marked watched) moves on to the next one
 * that is out, via injected `nextUp(videos, videoId)`.
 */
function veraResume(m, lib, nextUp) {
  const r = { videoId: lib.video_id || null, timeOffset: veraPlace(lib.timeOffset), duration: lib.duration || 0 };
  try {
    if (!m || !r.videoId || typeof nextUp !== "function") return r;
    const p = r.duration > 0 ? (r.timeOffset / r.duration) * 100 : 0;
    const videos = (m.videos || []).map((v) => (
      v.id === r.videoId ? Object.assign({}, v, { progress: Math.max(Number(v.progress) || 0, p) }) : v
    ));
    const next = nextUp(videos, r.videoId);
    return next && next.id ? { videoId: next.id, timeOffset: 0, duration: 0 } : r;
  } catch (_) {
    return r;
  }
}

function preview(m) {
  return {
    id: m.id,
    type: m.type,
    name: m.name,
    poster: m.poster || null,
    background: m.background || null,
    logo: m.logo || null,
    shape: m.posterShape || "poster",
    year: m.releaseInfo || null,
    runtime: m.runtime || null,
    imdb: m.imdbRating || imdbOf(m.links),
    genres: linksOf(m.links, "Genres"),
    description: veraText(m.description) || null,
    inLibrary: !!m.inLibrary,
    watched: !!m.watched,
    trailer: (m.trailerStreams && m.trailerStreams[0] && m.trailerStreams[0].ytId) || null,
    // (what a card doesn't draw but its list goes by: AdultSafetySpec.lean section 13)
    ...(veraAdultTitleMarked(m) ? { adult: true } : {}),
  };
}

function streamView(s) {
  const hints = s.behaviorHints || {};
  return {
    name: s.name || "",
    description: s.description || s.title || "",
    url: s.url || null,
    infoHash: s.infoHash || null,
    ytId: s.ytId || null,
    externalUrl: s.externalUrl || null,
    filename: hints.filename || null,
    bingeGroup: hints.bingeGroup || null,
    headers: (hints.proxyHeaders && hints.proxyHeaders.request) || null,
    progress: veraProgress(s.progress) || null,
    play: (s.deepLinks && s.deepLinks.player) || null,
    lastUsed: s.lastUsed == null ? null : !!s.lastUsed,
  };
}

function addonView(a) {
  const m = a.manifest || {};
  const hints = m.behaviorHints || {};
  return {
    transportUrl: a.transportUrl,
    id: m.id,
    name: m.name || m.id || "",
    version: m.version || "",
    description: m.description || "",
    logo: m.logo || null,
    types: m.types || [],
    official: !!(a.flags && a.flags.official),
    protected: !!(a.flags && a.flags.protected),
    configurable: !!hints.configurable,
    configurationRequired: !!hints.configurationRequired,
    installed: !!a.installed,
  };
}

function normalizeCatalogExtra(c) {
  if (Array.isArray(c && c.extra)) {
    return c.extra.filter((e) => e && e.name).map((e) => {
      const out = { name: String(e.name), isRequired: !!e.isRequired };
      if (out.name === "genre" && Array.isArray(e.options)) {
        out.options = e.options.filter((v) => v != null).map((v) => String(v));
      }
      return out;
    });
  }
  const supported = Array.isArray(c && c.extraSupported) ? c.extraSupported : [];
  const req = new Set(Array.isArray(c && c.extraRequired) ? c.extraRequired : []);
  const out = supported.filter(Boolean).map((name) => ({ name: String(name), isRequired: req.has(name) }));
  for (const name of req) {
    if (name && !supported.includes(name)) out.push({ name: String(name), isRequired: true });
  }
  return out;
}

/** The profile Vera wants is the one Stremio has loaded, and its addons aren't still on their way (Track B F-3). */
function addonsSettled(ctxState, want = "") {
  const profiles = Array.isArray(ctxState.userProfiles) ? ctxState.userProfiles : [];
  const selected = profiles.find((p) => p && p.selected);
  return (!want || ((selected && selected._id) || "") === want) && !ctxState.profile?.addonsLoading;
}

/**
 * Projects a raw ctx state into the compact native HTTP addon snapshot.
 * `settled` is addonsSettled(): includes Track B F-3 (`!ctxState.profile?.addonsLoading`).
 */
function projectAddonsSnapshot(ctxState, { viewer = "", want = "", wantProfile = "" } = {}) {
  want = want || wantProfile;
  const profiles = Array.isArray(ctxState.userProfiles) ? ctxState.userProfiles : [];
  const sel = profiles.find((p) => p && p.selected) || null;
  const stremioProfileId = (sel && sel._id) || "";
  const settled = addonsSettled(ctxState, want);
  const addons = ((ctxState.profile && ctxState.profile.addons) || []).map((a) => {
    const m = (a && a.manifest) || {};
    return {
      transportUrl: (a && a.transportUrl) || "",
      manifest: {
        id: m.id || "",
        ...(veraAdultTitleMarked(m) ? { adult: true } : {}),
        name: m.name || m.id || "",
        types: Array.isArray(m.types) ? m.types : [],
        idPrefixes: m.idPrefixes === undefined ? null : m.idPrefixes,
        resources: Array.isArray(m.resources) ? m.resources : [],
        catalogs: (Array.isArray(m.catalogs) ? m.catalogs : []).map((c) => ({
          id: (c && c.id) || "",
          type: (c && c.type) || "",
          name: (c && c.name) || (c && c.id) || "",
          ...(veraAdultTitleMarked(c) ? { adult: true } : {}),
          extra: normalizeCatalogExtra(c),
        })),
      },
    };
  });
  return { viewer, stremioProfileId, settled, addons };
}

/**
 * Builds the Stremio model views object with explicit dependency injection.
 */
function createEngineViews({
  keep = (items) => items,
  allowAdult = () => false,
  undecided = () => false,
  titleState = () => null,
  nextUp = null,
  getViewer = () => "",
  getViewerProfile = () => "",
} = {}) {
  function markedCatalog(row) {
    const manifest = row?.addon?.manifest;
    if (veraAdultTitleMarked(manifest) || veraAdultTitleMarked(row)) return true;
    // A projected catalog may omit the mark carried by its manifest entry.
    const id = row?.id || row?.request?.path?.id;
    const type = row?.type || row?.request?.path?.type;
    return Array.isArray(manifest?.catalogs) && manifest.catalogs.some((c) =>
      veraAdultTitleMarked(c) && (!type || !c.type || c.type === type) &&
      (id ? c.id === id : !!row?.name && c.name === row.name));
  }

  function catalogs(state, checking) {
    return {
      catalogs: (state.catalogs || []).map((c, index) => {
        const ready = !!(c.content && c.content.type === "Ready");
        const marked = markedCatalog(c);
        if (marked && !allowAdult()) return null;
        const all = ready ? c.content.content.map((m) => preview(marked ? { ...m, adult: true } : m)) : [];
        return {
          index,
          // the key Customise Home saves rows under
          key: `${(c.addon && c.addon.manifest && c.addon.manifest.id) || ""}/${c.type}/${c.id}`,
          id: c.id,
          name: c.name,
          type: c.type,
          addon: (c.addon && c.addon.manifest && c.addon.manifest.name) || "",
          // Discover for this row (See All)
          discover: (c.deepLinks && c.deepLinks.discover) || null,
          state: checking && ready && undecided(all) ? "Loading" : loadable(c.content),
          items: ready ? keep(all) : [],
        };
      }).filter(Boolean),
    };
  }

  return {
    ctx(c) {
      const auth = c.profile && c.profile.auth;
      const user = auth && auth.user;
      return {
        signedIn: !!user,
        veraShareAccount: user ? user.parent_id || user._id || "" : "",
        user: user ? { email: user.email, avatar: user.avatar || null } : null,
        addons: ((c.profile && c.profile.addons) || []).map((a) => ({
          id: a.manifest.id,
          name: a.manifest.name,
          logo: a.manifest.logo || null,
          transportUrl: a.transportUrl,
        })),
        settings: (c.profile && c.profile.settings) || {},
        premium: !!(c.profile && c.profile.hasPremium),
        veraViewer: (() => {
          const want = getViewerProfile() || "";
          if (want) {
            const sel = Array.isArray(c.userProfiles) ? c.userProfiles.find((p) => p && p.selected) : null;
            if (!sel || sel._id !== want) return "__unsettled__";
          }
          return getViewer() || "";
        })(),
      };
    },
    board: catalogs,
    search: (state) => catalogs(state, true),
    continue_watching_preview(s) {
      return {
        items: keep((s.items || []).map((i) => ({
          id: i._id,
          type: i.type,
          name: i.name,
          poster: i.poster || null,
          shape: i.posterShape || "poster",
          progress: veraProgress(i.progress),
          videoId: (i.state && i.state.videoId) || null,
          notifications: i.notifications || 0,
          play: (i.deepLinks && i.deepLinks.player) || null,
        }))),
      };
    },
    meta_details(s) {
      const meta = s.metaItem && s.metaItem.content;
      const m = meta && meta.type === "Ready" ? meta.content : null;
      if (veraAdultTitleMarked(m) && !allowAdult()) {
        return { selected: s.selected || null, state: "Err", meta: null, resume: null, streams: [] };
      }
      const lib = s.libraryItem && s.libraryItem.state;
      return {
        selected: s.selected || null,
        state: loadable(meta),
        vera: titleState(s.selected && s.selected.metaPath),
        meta: m && Object.assign(preview(m), {
          // (whether it's out at all: comingWhen)
          status: m.status || null,
          released: m.released || null,
          cast: linksOf(m.links, "Cast"),
          directors: linksOf(m.links, "Directors"),
          videos: (m.videos || []).map((v) => ({
            id: v.id,
            title: v.title || v.name || "",
            // (some addons and Cinemeta entries give the episode as "number", or only in the id)
            season: epNum(v.season, v.seriesInfo && v.seriesInfo.season, (/:(\d+):\d+$/.exec(v.id || "") || [])[1]),
            episode: epNum(v.episode, v.number, v.seriesInfo && v.seriesInfo.episode, (/:\d+:(\d+)$/.exec(v.id || "") || [])[1]),
            thumbnail: v.thumbnail || null,
            released: v.released || null,
            overview: v.overview || v.description || null,
            watched: !!v.watched,
            progress: veraProgress(v.progress) || null,
            upcoming: !!v.upcoming,
          })),
        }),
        resume: lib ? veraResume(m, lib, nextUp) : null,
        streams: (s.streams || []).filter((g) => !veraAdultTitleMarked(g.addon?.manifest) || (allowAdult() && veraAdultTitleMarked(m))).map((g) => ({
          addon: (g.addon && g.addon.manifest && g.addon.manifest.name) || "",
          state: g.content?.type === "Err" && (g.content.content === "EmptyContent" || g.content.content?.type === "EmptyContent") ? "Ready" : loadable(g.content),
          items: g.content && g.content.type === "Ready" ? g.content.content.map(streamView) : [],
        })),
      };
    },
    // See All / Categories: one catalog, its genres and its pages
    discover(s) {
      const marked = markedCatalog(s.catalog);
      const content = marked && !allowAdult() ? null : s.catalog && s.catalog.content;
      const selectable = s.selectable || {};
      const genre = (selectable.extra || []).find((e) => e.name === "genre");
      return {
        request: (s.selected && s.selected.request) || null,
        types: (selectable.types || []).map((t) => ({ type: t.type, selected: !!t.selected, link: (t.deepLinks && t.deepLinks.discover) || null })),
        catalogs: (selectable.catalogs || []).filter((c) => allowAdult() || !markedCatalog(c)).map((c) => ({ name: c.name, addon: (c.addon && c.addon.manifest && c.addon.manifest.name) || "", selected: !!c.selected, link: (c.deepLinks && c.deepLinks.discover) || null })),
        genres: genre ? genre.options.map((o) => o.value).filter((v) => v && (allowAdult() || !veraAdultTitleMarked({ genre: v }))) : [],
        state: loadable(content),
        items: content && content.type === "Ready" ? keep(content.content.map((m) => preview(marked ? { ...m, adult: true } : m))) : [],
        nextPage: !!selectable.nextPage,
      };
    },
    // Whether the streaming server (for torrents) answers, and where it is
    streaming_server(s) {
      return { url: (s.selected && s.selected.transportUrl) || null, state: loadable(s.settings) };
    },
    // Addons: the ones installed, and Stremio's Official and Community lists
    installed_addons(s) {
      return { items: (s.catalog || []).map(addonView) };
    },
    remote_addons(s) {
      const content = s.catalog && s.catalog.content;
      return {
        catalogs: ((s.selectable && s.selectable.catalogs) || []).map((c) => ({ name: c.name, selected: !!c.selected, id: (c.deepLinks && c.deepLinks.addons || "").split("/").pop() })),
        state: loadable(content),
        items: content && content.type === "Ready" ? content.content.map(addonView) : [],
      };
    },
    library(s) {
      return {
        selected: s.selected || null,
        items: keep((s.catalog || []).map((i) => ({
          id: i._id,
          type: i.type,
          name: i.name,
          poster: i.poster || null,
          shape: i.posterShape || "poster",
          progress: veraProgress(i.progress),
          watched: !!i.watched,
        }))),
        nextPage: !!(s.selectable && s.selectable.nextPage),
      };
    },
  };
}
  /* VERA:MODULE vera/bridge/addon-retry.js */
// Track B P2-2: retries PullAddonsFromAPI when a signed-in profile settles with no addons
// (mirrors vera/proofs/TrackBSpec.lean §6). Shared by the phone engine (engine-rpc.js) and the
// computer's bridge (desktop-bridge.js): each reads Core its own way and hands the state in.
// Bounded to ADDON_RETRY_DELAYS_MS.length tries; stops immediately on addons arriving, sign-out,
// or profileOwnerOf(ctx) change.

// Bounded backoff schedule (e.g. flaky mobile data drop during ProfileSwitched or cold start).
const ADDON_RETRY_DELAYS_MS = [2000, 8000, 30000];
// Watchdog clearing the in-flight mark if Core drops a PullAddonsFromAPI result without emitting
// an event (exceeds Core's 60 s WebEnv::fetch timeout).
const ADDON_RETRY_INFLIGHT_TIMEOUT_MS = 65000;

const hasAuthOf = (c) => !!(c && c.profile && c.profile.auth && c.profile.auth.key);
const addonsEmptyOf = (c) => !Array.isArray(c?.profile?.addons) || c.profile.addons.length === 0;

// Who the addons belong to: the account and the Stremio profile chosen in it
const profileOwnerOf = (c) => {
  const auth = c?.profile?.auth;
  const selected = Array.isArray(c?.userProfiles) ? c.userProfiles.find((p) => p?.selected) : null;
  return `${auth?.key || ""}|${auth?.user?._id || ""}|${selected?._id || ""}`;
};

// The core event saying a PullAddonsFromAPI ended, one way or the other
const isAddonsPullResult = (event, args) =>
  event === "AddonsPulledFromAPI" || event === "UserAddonsLocked" ||
  (event === "Error" && args?.source?.event === "AddonsPulledFromAPI");

/**
 * @param core      () => Stremio's core ({ getState, dispatch })
 * @param barrier   () => promise that settles once Core may be read
 * @param settledOf (ctxState) => boolean: the profile Vera wants is the one loaded
 * @param recheck   () => read ctx again and hand it to observe()
 * @param onEmpty   (attempts) => void: every retry came back empty (once per owner)
 */
function createAddonRetry({ core, barrier, settledOf, recheck, onEmpty, setTimeout, clearTimeout }) {
  const state = { owner: null, attempts: 0, timer: null, inFlight: false, inFlightTimer: null, loggedOwner: null };

  function cancelTimer() {
    if (state.timer != null) {
      try { clearTimeout(state.timer); } catch (_) { /* ignore */ }
      state.timer = null;
    }
  }

  function clearInFlight() {
    state.inFlight = false;
    if (state.inFlightTimer != null) {
      try { clearTimeout(state.inFlightTimer); } catch (_) { /* ignore */ }
      state.inFlightTimer = null;
    }
  }

  function reset() {
    cancelTimer();
    clearInFlight();
    state.owner = null;
    state.attempts = 0;
  }

  function observe(ctxState, settled) {
    if (!ctxState) return;
    const hasAuth = hasAuthOf(ctxState);
    const addonsEmpty = addonsEmptyOf(ctxState);
    const currentOwner = profileOwnerOf(ctxState);
    if (!hasAuth || !addonsEmpty) {
      reset();
      state.loggedOwner = null;
      return;
    }
    if (!settled) {
      if (state.owner === currentOwner) {
        cancelTimer();
      } else {
        reset();
      }
      return;
    }
    if (state.owner !== currentOwner) {
      cancelTimer();
      clearInFlight();
      state.owner = currentOwner;
      state.attempts = 0;
    }
    if (state.timer != null || state.inFlight) return;
    if (state.attempts >= ADDON_RETRY_DELAYS_MS.length) {
      if (state.loggedOwner !== currentOwner) {
        state.loggedOwner = currentOwner;
        try { onEmpty?.(state.attempts); } catch (_) { /* ignore */ }
      }
      return;
    }
    const scheduledOwner = currentOwner;
    const delay = ADDON_RETRY_DELAYS_MS[state.attempts];
    if (typeof setTimeout === "function") {
      state.timer = setTimeout(() => {
        state.timer = null;
        void fire(scheduledOwner);
      }, delay);
    }
  }

  async function fire(scheduledOwner) {
    try {
      await barrier();
      const c = core();
      if (!c || typeof c.getState !== "function" || typeof c.dispatch !== "function") {
        reset();
        return;
      }
      const ctxState = await c.getState("ctx");
      const currentOwner = profileOwnerOf(ctxState);
      const hasAuth = hasAuthOf(ctxState);
      const addonsEmpty = addonsEmptyOf(ctxState);
      const settled = !!ctxState && !!settledOf(ctxState);
      const canDispatch = state.owner === scheduledOwner &&
        !state.inFlight &&
        currentOwner === scheduledOwner &&
        hasAuth &&
        settled &&
        addonsEmpty &&
        state.attempts < ADDON_RETRY_DELAYS_MS.length;
      if (!canDispatch) {
        if (!hasAuth || !addonsEmpty || currentOwner !== scheduledOwner || state.owner !== scheduledOwner) {
          reset();
        }
        return;
      }
      state.attempts += 1;
      clearInFlight();
      state.inFlight = true;
      if (typeof setTimeout === "function") {
        state.inFlightTimer = setTimeout(() => {
          state.inFlightTimer = null;
          if (!state.inFlight || state.owner !== scheduledOwner) return;
          state.inFlight = false;
          void recheck();
        }, ADDON_RETRY_INFLIGHT_TIMEOUT_MS);
      }
      try {
        await c.dispatch({ action: "Ctx", args: { action: "PullAddonsFromAPI" } });
      } catch (_) {
        clearInFlight();
        // Re-evaluate backoff if dispatch threw synchronously/rejected before Core emitted an event.
        await recheck();
      }
    } catch (_) {
      clearInFlight();
    }
  }

  return { observe, clearInFlight, reset };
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
  /* VERA:MODULE vera/bridge/engine-rpc.js */
// Deep Mobile Engine RPC Module for Android Phone and iOS native screens.
// Owns native->JS RPC dispatch, debounced Stremio model watching, Kids/addon side channels,
// search/home/stream telemetry, direct resume orchestration, and foreground resumeSync.

// An answer with more than one list of titles: each goes through keep(), the rest stays as it is.
  const keepLists = async (r, keys, keep) => {
    if (!r) return r;
    const lists = await Promise.all(keys.map(async (key) => (Array.isArray(r[key]) ? [[key, await keep(r[key])]] : [])));
    return Object.assign({}, r, Object.fromEntries(lists.flat()));
  };

// The plugin lists the app asks for through `dx`, filtered by Kids/hidden title rules.
  const VERA_LISTS = {
    "phone.billboard": (r, keep) => keep(r),
    "phone.veraUpgradeBillboard": (r, keep) => (Array.isArray(r) ? keep(r) : r),
    "phone.veraBillboardLater": async (r, keep) => (r && Array.isArray(r.items) ? Object.assign({}, r, { items: await keep(r.items) }) : r),
    "phone.myList": async (r, keep) => (Array.isArray(r) ? (await Promise.all(r.map(async (g) => Object.assign({}, g, { items: await keep(g.items) })))).filter((g) => g.items.length) : r),
    "phone.airing": (r, keep) => keep(r, "series"),
    "phone.veraAiringLater": (r, keep) => (Array.isArray(r) ? keep(r, "series") : r),
    "phone.forYou": async (r, keep) => (r && Array.isArray(r.items) ? Object.assign({}, r, { items: await keep(r.items) }) : r),
    // (New for you is built with For you and kept up to 6 h: a title hidden since must still leave it, REV 105 review)
    "phone.veraNewForYou": async (r, keep) => (r && Array.isArray(r.items) ? Object.assign({}, r, { items: await keep(r.items) }) : r),
    "phone.veraMoodRows": async (r, keep) => (r && Array.isArray(r.rows) ? Object.assign({}, r, { rows: (await Promise.all(r.rows.map(async (row) => Object.assign({}, row, { items: await keep(row.items || []) })))).filter((row) => row.items.length) }) : r),
    "phone.veraMoodSeeds": async (r, keep) => (r && Array.isArray(r.items) ? Object.assign({}, r, { items: await keep(r.items) }) : r),
    // Only arrays of titles (vera/stats/contract.js): a person or a genre has no title id, so keep() would drop every one
    "phone.statsV3": (r, keep) => keepLists(r, ["topTitles", "liked", "dropped"], keep),
    "phone.statsHistory": (r, keep) => keepLists(r, ["rows", "imported", "hidden"], keep),
    "phone.statsStory": (r, keep) => keepLists(r, ["titles"], keep),
    "phone.statsDecadeTitles": (r, keep) => keepLists(r, ["items", "seen"], keep),
  };

function createEngineRpc({
  win: window = globalThis,
  send,
  hub,
  coreReady: sharedCoreReady,
  setTimeout = globalThis.setTimeout,
  clearTimeout = globalThis.clearTimeout,
  playCheckMs,
  console: log = globalThis.console,
} = {}) {
  const core = () => window.core;
  const coreProfile = createCoreProfile({ core, onCoreEvent: window.__veraOnCoreEvent });
  const coreReady = sharedCoreReady || hub?.coreReady || new Promise((resolve) => {
    const look = () => (core() && core().getState ? resolve() : setTimeout(look, 100));
    look();
  });

  // Vera: kids profiles and hidden titles (the plugin's phone.veraVerdict, by the computer's rules)
  const veraPhone = () => {
    const p = window.__dxbi && window.__dxbi.phone;
    return p && typeof p.veraVerdict === "function" ? p : null;
  };

  // (dx.bi's plugin loads with the page: lists wait for it, however long, so a kids profile never gets
  // them unfiltered. It says it's there by setting window.__dxbi, heard here without a timer.)
  let resolveDxbiReady = null;
  const veraDxbiReady = window.__dxbi ? Promise.resolve() : new Promise((r) => { resolveDxbiReady = r; });
  const veraPlugin = veraPhone()
    ? Promise.resolve()
    : new Promise((resolve) => {
        let value = window.__dxbi;
        Object.defineProperty(window, "__dxbi", {
          configurable: true,
          enumerable: true,
          get() { return value; },
          set(v) {
            value = v;
            if (v && resolveDxbiReady) { const r = resolveDxbiReady; resolveDxbiReady = null; r(); }
            if (!veraPhone()) return;
            Object.defineProperty(window, "__dxbi", { configurable: true, enumerable: true, writable: true, value: v });
            resolve();
          },
        });
      });

  const veraAsked = new Map(); // "type:id" being looked up -> the fields to send again once it's known
  let veraField = null; // the field whose view is being worked out
  let veraRulesNow = null;

  function veraAsk(phone, type, id) {
    const key = type + ":" + id;
    const fields = veraAsked.get(key);
    if (fields) {
      if (veraField) fields.add(veraField);
      return;
    }
    veraAsked.set(key, new Set(veraField ? [veraField] : []));
    new Promise((resolve) => resolve(phone.veraDecide(type, id))).catch(() => false).then(() => {
      const again = veraAsked.get(key) || new Set();
      veraAsked.delete(key);
      again.forEach(push);
    });
  }

  // Whether 18+ is on for who's watching, asked once for a list and only when it has a marked title
  // (AdultSafetySpec.lean section 13; `preview` in views.js marks them)
  function veraMarkedOff(phone) {
    let on = null;
    return (i) => {
      if (i.adult !== true) return false;
      if (on === null) {
        try {
          on = typeof phone.veraRulesSnapshot === "function" && phone.veraRulesSnapshot().adultContent === true;
        } catch (_) {
          on = false;
        }
      }
      return !on;
    };
  }

  // whether any of these titles is still being decided (asked for by veraKeep); no plugin yet: none decided
  function veraUndecided(items) {
    const phone = veraPhone();
    if (!Array.isArray(items) || !items.length) return false;
    if (!phone) return true;
    const markedOff = veraMarkedOff(phone);
    return items.some((i) => i && i.id && i.type && !markedOff(i) && phone.veraVerdict(i.type, i.id) === null);
  }

  // only what may show (a title with no id or type is left as it is)
  function veraKeep(items) {
    const phone = veraPhone();
    if (!Array.isArray(items)) return items;
    if (!phone) return [];
    const markedOff = veraMarkedOff(phone);
    return items.filter((i) => {
      if (!i || !i.id || !i.type) return true;
      if (markedOff(i)) return false;
      const v = phone.veraVerdict(i.type, i.id);
      if (v === null) veraAsk(phone, i.type, i.id);
      return v === true;
    });
  }

  // a title's page: "Not for <name>" on a kids profile, Hide and Allow for kids
  function veraTitle(path) {
    const phone = veraPhone();
    if (!path || !path.type || !path.id) return null;
    if (!phone || typeof phone.veraTitle !== "function") return { block: "pending", viewer: "", hidden: false, allowed: false, canAllow: false };
    const t = phone.veraTitle(path.type, path.id);
    if (t && t.block === "pending") veraAsk(phone, path.type, path.id);
    return t;
  }

  const views = createEngineViews({
    keep: veraKeep,
    allowAdult: () => !veraMarkedOff(veraPhone())({ adult: true }),
    undecided: veraUndecided,
    titleState: veraTitle,
    nextUp: (videos, savedId) => {
      const phone = window.__dxbi && window.__dxbi.phone;
      return phone && typeof phone.veraNextUp === "function" ? phone.veraNextUp(videos, savedId) : null;
    },
    getViewer: () => (window.__dxbi && typeof window.__dxbi.veraViewer === "function" && window.__dxbi.veraViewer()) || "",
    getViewerProfile: () => (window.__dxbi && typeof window.__dxbi.veraViewerProfile === "function" && window.__dxbi.veraViewerProfile()) || "",
  });

  // Side-channel snapshots (Kids rules & addon manifests for native HTTP)
  let veraRulesSnapLast = null;
  let veraAddonsSnapLast = null;

  // Track B P2-2: empty-addons-after-settled retry (addon-retry.js), fed by pushAddons below.
  const addonRetry = createAddonRetry({
    core,
    barrier: () => veraCoreBarrier,
    settledOf: (ctxState) => snapshotAddons(ctxState).settled,
    recheck: () => pushAddonsFromCore(),
    onEmpty: (retries) => window.veraLog?.add?.("addons", "empty", { retries }),
    setTimeout,
    clearTimeout,
  });

  function snapshotAddons(ctxState) {
    const want = window.__dxbi && typeof window.__dxbi.veraViewerProfile === "function" ? window.__dxbi.veraViewerProfile() : "";
    const viewer = (window.__dxbi && typeof window.__dxbi.veraViewer === "function" && window.__dxbi.veraViewer()) || "";
    return projectAddonsSnapshot(ctxState, { viewer, want });
  }

  function pushRules(force) {
    try {
      const phone = veraPhone();
      if (!phone || typeof phone.veraRulesSnapshot !== "function") return;
      const data = phone.veraRulesSnapshot();
      const raw = JSON.stringify(data);
      if (!force && raw === veraRulesSnapLast) return;
      veraRulesSnapLast = raw;
      send({ type: "rules", data });
    } catch (_) { /* plugin not settled */ }
  }

  function pushAddons(ctxState, force) {
    try {
      if (!ctxState) return;
      const data = snapshotAddons(ctxState);
      addonRetry.observe(ctxState, !!data.settled);
      const raw = JSON.stringify(data);
      if (!force && raw === veraAddonsSnapLast) return;
      veraAddonsSnapLast = raw;
      send({ type: "addons", data });
    } catch (_) { /* ignore */ }
  }

  // P1-1: shared barrier ensuring viewerLibrary.patch(live) runs before any dxbi-engine.js read in both init orders
  const veraCoreBarrier = Promise.all([coreReady, veraPlugin]).then(() => {
    try { window.__dxbi?.veraEnsureCore?.(); } catch (_) { /* keep going */ }
  });

  // (P3-5 + Track B F-3: if a prior AddonCollectionGet/PullAddonsFromAPI failed, Core latches
  // profile.addonsLocked = true; if a ProfileSwitched pull is in flight, Core holds
  // profile.addonsLoading = true. Core rejects InstallAddon/UpgradeAddon/UninstallAddon while either
  // flag is set. Wait for the active pull (dispatching PullAddonsFromAPI only when addonsLocked is
  // set), guarding against account/profile switches during the async wait.)
  const addonsMutBlocked = (c) => !!(c && c.profile && (c.profile.addonsLocked || c.profile.addonsLoading));
  async function ensureAddonsUnlocked(expectedOwner = null) {
    await veraCoreBarrier;
    let ctx = await core().getState("ctx");
    const owner = expectedOwner != null ? expectedOwner : profileOwnerOf(ctx);
    if (profileOwnerOf(ctx) !== owner) throw new Error("Profile changed");
    if (!addonsMutBlocked(ctx)) return ctx;
    const shouldDispatchPull = !!(ctx && ctx.profile && ctx.profile.addonsLocked);
    let off = null;
    let timer = null;
    try {
      const subscribe = typeof window.__veraOnCoreEvent === "function" ? window.__veraOnCoreEvent : null;
      const wait = subscribe
        ? new Promise((resolve) => {
            let done = false;
            const finish = () => {
              if (done) return;
              done = true;
              if (timer && typeof clearTimeout === "function") clearTimeout(timer);
              timer = null;
              if (off) { const u = off; off = null; try { u(); } catch (_) {} }
              resolve();
            };
            try {
              off = subscribe((ev) => {
                if (!ev) return;
                if (ev.name === "CoreEvent" && ev.args) {
                  const name = ev.args.event;
                  const src = ev.args.args && ev.args.args.source && ev.args.args.source.event;
                  if (name === "AddonsPulledFromAPI" || name === "UserAddonsLocked" || name === "UserAuthenticated" || name === "UserLoggedOut" || name === "ProfileSwitched" || (name === "Error" && (src === "AddonsPulledFromAPI" || src === "UserAddonsLocked"))) {
                    finish();
                  }
                } else if (ev.name === "NewState" && (!Array.isArray(ev.args) || ev.args.includes("ctx"))) {
                  core().getState("ctx").then((c) => {
                    if (profileOwnerOf(c) !== owner || !addonsMutBlocked(c)) finish();
                  }).catch(() => {});
                }
              });
            } catch (_) {
              finish();
            }
            if (!done && typeof setTimeout === "function") timer = setTimeout(finish, 5000);
          })
        : Promise.resolve();
      if (shouldDispatchPull) {
        await core().dispatch({ action: "Ctx", args: { action: "PullAddonsFromAPI" } });
      }
      await wait;
    } finally {
      if (timer && typeof clearTimeout === "function") clearTimeout(timer);
      if (off) { try { off(); } catch (_) {} }
    }
    ctx = await core().getState("ctx");
    if (profileOwnerOf(ctx) !== owner) throw new Error("Profile changed");
    if (addonsMutBlocked(ctx)) throw new Error("Stremio didn't answer");
    return ctx;
  }

  async function pushAddonsFromCore(force) {
    try {
      await veraCoreBarrier;
      const ctxState = await core().getState("ctx");
      pushAddons(ctxState, force);
    } catch (_) { /* core not ready */ }
  }

  veraPlugin.then(() => { pushRules(); pushAddonsFromCore(); }).catch(() => {});

  function veraRulesChanged() {
    const phone = veraPhone();
    const nowRules = phone && typeof phone.veraRules === "function" ? phone.veraRules() : null;
    const changed = veraRulesNow !== null && nowRules !== veraRulesNow;
    veraRulesNow = nowRules;
    if (changed || veraRulesSnapLast === null) pushRules();
    if (changed) watched.forEach(push);
  }

  const view = (field, state) => {
    if (!views[field]) return state;
    veraField = field;
    try {
      veraRulesChanged();
      return views[field](state || {});
    } finally {
      veraField = null;
    }
  };

  // ---------------------------------------------------------------------------
  // Watching models: Stremio's worker says which fields changed (NewState);
  // each watched one is read and sent, at most every 150 ms
  // ---------------------------------------------------------------------------
  let veraSearchLatest = null;
  let veraSearchReady = null;
  let veraSearchQueue = Promise.resolve();
  let veraPlaybackRequest = 0;

  // (Vera's viewer and Stremio's selected profile agree: during a switch one leads the other for a moment.
  // Asked of both each time, nothing remembered about a viewer->profile mapping; only Core's currently
  // selected profile id is cached on veraProfileSettled._c while onCoreEvent is active, guarded by a
  // monotonic generation counter so a stale getState("ctx") resolving after an invalidation can never
  // write an old profile id back. Stored on the function so sliced unit tests stay self-contained. REV 53)
  function noteCoreSelectedProfile(ctx, genBefore) {
    const c = veraProfileSettled._c;
    if (!c || !c.events || c.gen !== genBefore || !ctx || typeof ctx !== "object") return;
    const selected = (Array.isArray(ctx.userProfiles) ? ctx.userProfiles : []).find((p) => p?.selected);
    c.id = selected?._id || "";
  }
  function invalidateCoreSelectedProfile() {
    const c = veraProfileSettled._c;
    if (!c) return;
    c.gen += 1;
    c.id = undefined;
  }
  async function veraProfileSettled() {
    const want = window.__dxbi?.veraViewerProfile?.() || "";
    if (!want) return true;
    const c = veraProfileSettled._c;
    if (c && c.events && c.id !== undefined) return !c.id || c.id === want;
    const genBefore = c ? c.gen : 0;
    const ctx = await core().getState("ctx");
    const selected = (Array.isArray(ctx?.userProfiles) ? ctx.userProfiles : []).find((p) => p?.selected);
    if (c && c.events && c.gen === genBefore) c.id = selected?._id || "";
    return !selected || selected._id === want;
  }
  veraProfileSettled._c = { events: false, id: undefined, gen: 0 };

  async function veraWaitSettled(current) {
    while (current()) {
      if (await veraProfileSettled()) return current();
      await new Promise((r) => setTimeout(r, 250));
    }
    return false;
  }

  let veraHomeLog;
  function veraResetHomeLog() {
    clearTimeout(veraHomeLog?.timer);
    veraHomeLog = null;
  }
  function veraFinishHomeLog(home, code, details) {
    if (home.finished) return;
    home.finished = true;
    clearTimeout(home.timer);
    if (code) window.veraLog?.add("home", code, details);
  }
  function veraStartHomeLog() {
    veraResetHomeLog();
    const home = (veraHomeLog = { rows: null, range: null });
    home.timer = setTimeout(() => {
      // A hung read leaves no counts. With a snapshot, count only unfinished rows in the requested range.
      const stuck = home.rows?.filter((row) => row.state !== "Ready" && row.state !== "Err").length;
      veraFinishHomeLog(home, "slow", { seconds: 30, addonCount: stuck });
    }, 30000);
  }
  function veraReadHomeLog(home, data) {
    const { start, end } = home.range;
    home.rows = (data?.catalogs || []).slice(start, end);
    if (home.rows.length && home.rows.every((row) => row.state === "Err")) {
      veraFinishHomeLog(home, "failed", { addonCount: home.rows.length });
    } else if (home.rows.every((row) => row.state === "Ready" || row.state === "Err")) {
      veraFinishHomeLog(home);
    }
  }

  function veraSearchProblems(request, state, timedOut) {
    const vLog = window.veraLog;
    if (!vLog?.enabled() || request !== veraSearchLatest || request.viewer !== window.__dxbi?.veraViewer?.()) return;
    if (!timedOut && state) request.lastState = state;
    if (timedOut && !request.range) {
      if (!request.problems.has("slow") && vLog.add("search", "slow", { seconds: 10 })) request.problems.add("slow");
      return;
    }
    const { start, end } = request.range || { start: 0, end: 0 };
    const catalogs = (state?.catalogs || []).slice(start, end);
    const waiting = catalogs.filter((row) => ["None", "Loading"].includes(loadable(row.content)));
    function once(key, code, details) {
      if (!request.problems.has(key) && vLog.add("search", code, details)) request.problems.add(key);
    }
    const failure = (row) => (row.content?.type === "Err" ? row.content.content || {} : null);
    const answered = (row) => row.content?.type === "Ready" || failure(row)?.type === "EmptyContent";
    for (const [index, row] of catalogs.entries()) {
      const named = String(row.addon?.manifest?.name || "");
      const addon = named.length <= 40 && [...named].every((ch) => /[a-z0-9 .|&()'+:-]/i.test(ch)) && named.trim() ? named : "an addon";
      const err = failure(row);
      if (err && err.type !== "EmptyContent") {
        once("err" + index, "addon", {
          addon,
          errorCode: err.type === "Env" ? err.content?.code : undefined,
          error: err.type === "UnexpectedResponse" ? "UnexpectedResponse" : undefined,
        });
      } else if (timedOut && waiting.includes(row)) once("time" + index, "timeout", { addon, seconds: 10 });
    }
    const noLists = !!state && !catalogs.length;
    if (catalogs.length && (timedOut || !waiting.length) && !catalogs.some(answered)) once("none", "none");
    if (timedOut && !noLists && (!catalogs.length || waiting.length)) once("slow", "slow", { seconds: 10 });
    if (noLists) clearTimeout(request.problemTimer);
    if (!timedOut && catalogs.length && !waiting.length) {
      clearTimeout(request.problemTimer);
      if (Date.now() - request.started >= 10000) once("settled", "settled", { seconds: Math.round((Date.now() - request.started) / 1000) });
    }
  }

  async function veraReadSearch() {
    const request = veraSearchReady;
    if (!request) return null;
    const state = await core().getState("search");
    if (!(await veraProfileSettled())) return null;
    const query = state?.selected?.extra?.find(([name]) => name === "search")?.[1];
    if (request !== veraSearchReady || request.query !== query || window.__dxbi?.veraViewer?.() !== request.viewer) return null;
    if (window.veraLog) veraSearchProblems(request, state, false);
    return { ...view("search", state), request: request.id };
  }

  // Vera (REV 120): how long the open title's streams take, for the problem log
  let veraStreams = null;
  function veraTimeStreams(id) {
    veraStreams?.first?.(undefined, true);
    veraStreams?.all?.(undefined, true);
    const start = window.veraLog?.startOperation;
    veraStreams = id && start ? { id, first: start("first stream"), all: start("streams ready") } : null;
  }
  // The title just played, shown again: not something the viewer opened, so a play they asked for since goes on
  async function veraShowAfterPlaying(args) {
    veraTimeStreams(args.streamPath?.id);
    await core().dispatch({ action: "Load", args: { model: "MetaDetails", args } }, "meta_details");
    push("meta_details");
  }
  function veraReadStreams(state) {
    const groups = Array.isArray(state?.streams) ? state.streams : [];
    if (!veraStreams || state?.selected?.streamPath?.id !== veraStreams.id) return;
    if (!groups.length) { veraTimeStreams(null); return; }
    if (groups.some((g) => g.content?.type === "Ready" && g.content.content?.length)) veraStreams.first?.();
    if (groups.some((g) => ["None", "Loading"].includes(loadable(g.content)))) return;
    veraStreams.first?.(undefined, true);
    const failed = groups.every((g) => g.content?.type === "Err" && g.content.content?.type !== "EmptyContent");
    veraStreams.all?.(failed ? {} : undefined);
    veraStreams = null;
  }

  const watched = new Set();
  const due = new Map();
  const lastPushAt = new Map();
  let veraRawSearch = null; // { request, viewer } for non-veraSearch (iOS) Search staleness gating (P5-1)
  let veraRawSearchSeq = 0;

  // Leading-edge + 150 ms trailing-edge throttle: the first push for a quiet field fires immediately (0 ms)
  // while rapid bursts coalesce into a single trailing read at 150 ms.
  function push(field) {
    if (!watched.has(field) || due.has(field)) return;
    const now = Date.now();
    const elapsed = now - (lastPushAt.get(field) || 0);
    const delayMs = elapsed >= 150 ? 0 : 150 - elapsed;
    due.set(field, setTimeout(async () => {
      due.delete(field);
      lastPushAt.set(field, Date.now());
      try {
        await veraCoreBarrier;
        if (field === "search" && veraSearchLatest) {
          const data = await veraReadSearch();
          if (data && data.request === veraSearchReady?.id) send({ type: "state", field, data });
        } else {
          const rawSearch = field === "search" ? veraRawSearch : null;
          const home = field === "board" ? veraHomeLog : null;
          const range = home?.range;
          const ctxGenBefore = field === "ctx" && veraProfileSettled._c ? veraProfileSettled._c.gen : 0;
          let state;
          try { state = await core().getState(field); }
          catch (err) {
            if (home && home === veraHomeLog) veraFinishHomeLog(home, "failed", { error: err?.name });
            throw err;
          }
          if (field === "search" && rawSearch && rawSearch !== veraRawSearch) return;
          const data = view(field, state);
          if (field === "search" && rawSearch && data && typeof data === "object") {
            data.request = rawSearch.request;
            data.viewer = rawSearch.viewer;
          }
          if (field === "ctx") {
            noteCoreSelectedProfile(state, ctxGenBefore);
            pushAddons(state);
            pushRules();
          }
          if (state && home && home === veraHomeLog && range && home.range === range) veraReadHomeLog(home, data);
          send({ type: "state", field, data });
          if (field === "meta_details") veraReadStreams(state);
        }
      } catch (err) {
        log?.warn?.("[dx.bi engine] state failed", field, err);
      }
    }, delayMs));
  }

  // Subscribes to dxbi-tv.js's shared DOCUMENT_START window.onCoreEvent hub (P1-3)
  const VERA_ACCOUNT_EVENTS = new Set(VERA_ACCOUNT_EVENT_LIST);
  const onCoreEvent = (event) => {
    if (!event) return;
    if (event.name === "NewState" && Array.isArray(event.args)) {
      if (event.args.includes("ctx")) invalidateCoreSelectedProfile();
      event.args.forEach(push);
    } else if (event.name === "CoreEvent" && event.args) {
      if (event.args.event === "ProfileSwitched" || event.args.event === "UserAuthenticated") {
        veraResetHomeLog();
        invalidateCoreSelectedProfile();
        window.veraLog?.tellNative?.();
        if (event.args.event === "UserAuthenticated") { try { window.__dxbi?.phone?.veraSignedIn?.(); } catch (_) {} }
        veraSearchReady = null;
        veraRawSearchSeq += 1;
        veraRawSearch = null;
        send({ type: "state", field: "search", data: null });
        pushRules(true);
        pushAddonsFromCore(true);
        if (veraSearchLatest) ops.veraSearch(veraSearchLatest);
      }
      if (isAddonsPullResult(event.args.event, event.args.args)) {
        addonRetry.clearInFlight();
        pushAddonsFromCore();
      }
      if (VERA_ACCOUNT_EVENTS.has(event.args.event)) {
        invalidateCoreSelectedProfile();
        if (event.args.event === "UserLoggedOut" || event.args.event === "SessionDeleted") {
          addonRetry.reset();
          veraRawSearchSeq += 1;
          veraRawSearch = null;
        }
        veraRulesSnapLast = null;
        veraAddonsSnapLast = null;
        setTimeout(() => { try { window.__dxbi?.phone?.veraWatchAccount?.(); } catch (err) { log?.warn?.("[Vera] account watch", err); } }, 0);
      }
      send({ type: "event", event: event.args.event, args: event.args.args || null });
    }
  };
  if (typeof window.__veraOnCoreEvent === "function") {
    veraProfileSettled._c.events = true;
    window.__veraOnCoreEvent(onCoreEvent);
  } else {
    log?.warn?.("[dx.bi engine] can't hear Stremio's events (missing hub)");
  }

  const initialSharedResumeSync = typeof window.__veraBridge?.resumeSync === "function" ? window.__veraBridge.resumeSync : null;

  async function runResumeSync() {
    if (hub && typeof hub.safeResumeSync === "function") return hub.safeResumeSync();
    if (initialSharedResumeSync) return initialSharedResumeSync();
    const lateShared = typeof window.__veraBridge?.resumeSync === "function" && window.__veraBridge.resumeSync !== safeResumeSync
      ? window.__veraBridge.resumeSync
      : null;
    if (lateShared) return lateShared();
    return { ok: false, skipped: "unavailable", dispatched: [], failed: [] };
  }

  // ---------------------------------------------------------------------------
  // What native can ask for
  // ---------------------------------------------------------------------------
  const ops = {
    veraSearch(request) {
      clearTimeout(veraSearchLatest?.problemTimer);
      veraSearchLatest = request;
      veraSearchReady = null;
      request.started = Date.now();
      request.range = null;
      request.problems ||= new Set();
      if (window.veraLog?.enabled()) {
        request.problemTimer = setTimeout(async () => {
          if (!window.veraLog.enabled()) return;
          const asked = veraSearchReady === request
            ? await Promise.race([core().getState("search").catch(() => null), new Promise((ok) => setTimeout(() => ok(null), 2000))])
            : null;
          veraSearchProblems(request, asked || request.lastState || null, true);
        }, 10000);
      }
      const run = veraSearchQueue.then(async () => {
        await veraPlugin;
        const current = () => veraSearchLatest === request && window.__dxbi?.veraViewer?.() === request.viewer;
        if (!(await veraWaitSettled(current))) return;
        await ops.unload({ field: "search" });
        if (!current()) return;
        await ops.load({ field: "search", model: "CatalogsWithExtra", args: { extra: [["search", request.query]] } });
        if (!current()) return;
        veraSearchReady = request;
        request.range = { start: 0, end: 20 };
        await ops.loadRange({ field: "search", ...request.range });
        push("search");
      });
      veraSearchQueue = run.catch(() => {
        if (veraSearchLatest === request) window.veraLog?.add("search", "request");
      });
      return run;
    },
    watch({ fields }) {
      for (const f of fields || []) {
        if (!watched.has(f)) { watched.add(f); push(f); }
      }
    },
    async get({ field }) { await veraCoreBarrier; return view(field, await core().getState(field)); },
    async load({ field, model, args, veraSearchRequest, veraSearchViewer }) {
      if (field === "board") veraStartHomeLog();
      if (field === "meta_details") { ++veraPlaybackRequest; veraTimeStreams(args?.streamPath?.id); }
      try { window.__dxbi?.veraEnsureCore?.(); } catch (_) { /* keep going */ }
      let rawSeq = 0;
      if (field === "search") {
        rawSeq = ++veraRawSearchSeq;
        const queued = due.get("search");
        if (queued) { clearTimeout(queued); due.delete("search"); }
        veraRawSearch = null;
      }
      await core().dispatch({ action: "Load", args: args === undefined ? { model } : { model, args } }, field);
      if (field === "search" && rawSeq === veraRawSearchSeq) {
        veraRawSearch = veraSearchRequest != null ? { request: veraSearchRequest, viewer: String(veraSearchViewer || "") } : null;
      }
      push(field);
    },
    async unload({ field }) {
      if (field === "meta_details") veraTimeStreams(null);
      await core().dispatch({ action: "Unload" }, field);
    },
    async dispatch({ action, field }) { await core().dispatch(action, field); },
    async loadRange({ field, start, end }) {
      if (field === "board" && veraHomeLog && !veraHomeLog.range) {
        veraHomeLog.range = { start, end };
        veraHomeLog.rows = null;
      }
      await core().dispatch({ action: "CatalogsWithExtra", args: { action: "LoadRange", args: { start, end } } }, field);
    },
    async library({ add }) {
      const s = await core().getState("meta_details");
      const meta = s && s.metaItem && s.metaItem.content;
      if (!meta || meta.type !== "Ready") throw new Error("no title open");
      const item = meta.content;
      await core().dispatch({ action: "Ctx", args: add ? { action: "AddToLibrary", args: item } : { action: "RemoveFromLibrary", args: item.id } });
      push("meta_details");
    },
    async watched({ value, viewer }) {
      const veraViewer = veraOwner();
      const veraMayMark = veraMarker(viewer);
      const veraOpen = Promise.resolve(core().getState("meta_details")).catch(() => null);
      veraMayMark();
      await core().dispatch({ action: "MetaDetails", args: { action: "MarkAsWatched", args: !!value } }, "meta_details");
      void Promise.race([veraOpen, new Promise((ok) => setTimeout(() => ok(null), 3000))]).then((o) => veraLogMark(value, o?.metaItem?.content?.content?.id, veraViewer));
      push("meta_details");
      return { ok: true, watched: !!value };
    },
    async videoWatched({ id, value, upTo, viewer }) {
      const veraViewer = veraOwner();
      const veraMayMark = veraMarker(viewer);
      const s = await core().getState("meta_details");
      const meta = s && s.metaItem && s.metaItem.content;
      if (!meta || meta.type !== "Ready") throw new Error("no title open");
      const videos = meta.content.videos || [];
      const video = videos.find((v) => v.id === id);
      let titleWatched = !!value;
      if (!video) {
        if (id !== meta.content.id) throw new Error("that isn't this title's");
        veraMayMark();
        await core().dispatch({ action: "MetaDetails", args: { action: "MarkAsWatched", args: !!value } }, "meta_details");
      } else {
        const list = upTo ? videos.filter((v) => v.season === video.season && v.episode != null && v.episode <= video.episode) : [video];
        for (const v of list) {
          veraMayMark();
          await core().dispatch({ action: "MetaDetails", args: { action: "MarkVideoAsWatched", args: [v, !!value] } }, "meta_details");
        }
        if (meta.content.type === "series" || id !== meta.content.id) {
          const changed = new Set(list.map((v) => v.id));
          const released = videos.filter((v) => (v.season == null || v.season > 0) && !v.upcoming);
          if (released.length > 0) {
            titleWatched = released.every((v) => (changed.has(v.id) ? !!value : !!v.watched));
          }
        }
      }
      veraLogMark(value, id, veraViewer);
      push("meta_details");
      return {
        ok: true,
        titleId: meta.content.id || id,
        titleType: meta.content.type || "",
        watched: titleWatched,
      };
    },
    async dismiss({ id }) {
      const veraViewer = veraOwner();
      await core().dispatch({ action: "Ctx", args: { action: "RewindLibraryItem", args: id } });
      await core().dispatch({ action: "Ctx", args: { action: "DismissNotificationItem", args: id } });
      if (veraStill(veraViewer)) window.veraLog?.add("library", "dismissed", { title: id, account: veraViewer.account });
    },
    async addonInstall({ transportUrl }) {
      const startCtx = await ensureAddonsUnlocked();
      const owner = profileOwnerOf(startCtx);
      const remote = await core().getState("remote_addons");
      const content = remote && remote.catalog && remote.catalog.content;
      const found = content && content.type === "Ready" ? content.content.find((a) => a.transportUrl === transportUrl) : null;
      if (!found) throw new Error("that addon isn't in the list any more");
      await ensureAddonsUnlocked(owner);
      await core().dispatch({ action: "Ctx", args: { action: "InstallAddon", args: { manifest: found.manifest, transportUrl: found.transportUrl, flags: found.flags } } });
      push("installed_addons");
      push("remote_addons");
      pushAddonsFromCore(true);
    },
    async addonUninstall({ transportUrl }) {
      const ctx = await ensureAddonsUnlocked();
      const found = ((ctx && ctx.profile && ctx.profile.addons) || []).find((a) => a.transportUrl === transportUrl);
      if (!found) throw new Error("that addon isn't installed");
      if (found.flags && found.flags.protected) throw new Error("dx.bi needs this addon");
      await core().dispatch({ action: "Ctx", args: { action: "UninstallAddon", args: found } });
      push("installed_addons");
      push("remote_addons");
      pushAddonsFromCore(true);
    },
    async addonFromUrl({ url }) {
      const transportUrl = String(url || "").trim().replace(/^stremio:\/\//, "https://");
      if (!/^https?:\/\/.+/.test(transportUrl)) throw new Error("That isn't an addon link");
      if (/^http:\/\//i.test(transportUrl)) {
        const authority = (transportUrl.slice(7).split(/[/?#]/, 1)[0] || "");
        if (!authority || authority.includes("@")) throw new Error("Remote addons must use HTTPS");
        const m = /^(\[[0-9a-f:.]+\]|[^:]+)(?::\d{1,5})?$/i.exec(authority);
        const h = (m ? m[1] : "").toLowerCase().replace(/^\[|\]$/g, "").replace(/\.+$/, "");
        const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
        const v4Valid = !!(v4 && v4.slice(1).every((o) => Number(o) <= 255));
        const isPrivateV4 = v4Valid && (
          Number(v4[1]) === 127 ||
          Number(v4[1]) === 10 ||
          (Number(v4[1]) === 192 && Number(v4[2]) === 168) ||
          (Number(v4[1]) === 172 && Number(v4[2]) >= 16 && Number(v4[2]) <= 31) ||
          (Number(v4[1]) === 100 && Number(v4[2]) >= 64 && Number(v4[2]) <= 127)
        );
        const isLocalV6 = h === "::1" || /^f[cd][0-9a-f]{2}:/i.test(h) || /^fe[89ab][0-9a-f]:/i.test(h);
        const isSingleLabel = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(h) && !/^\d+$/.test(h) && !/^0x[0-9a-f]+$/i.test(h);
        const isLocal = h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local") || isPrivateV4 || isLocalV6 || isSingleLabel;
        if (!h || !isLocal) throw new Error("Remote addons must use HTTPS");
      }
      const startCtx = await ensureAddonsUnlocked();
      const owner = profileOwnerOf(startCtx);
      await core().dispatch({ action: "Load", args: { model: "AddonDetails", args: { transportUrl } } }, "addon_details");
      for (let i = 0; i < 60; i++) {
        const s = await core().getState("addon_details");
        const remote = s && s.remoteAddon && s.remoteAddon.content;
        if (remote && remote.type === "Ready") {
          await ensureAddonsUnlocked(owner);
          await core().dispatch({ action: "Ctx", args: { action: "InstallAddon", args: remote.content } });
          push("installed_addons");
          pushAddonsFromCore(true);
          return remote.content.manifest && remote.content.manifest.name;
        }
        if (remote && remote.type === "Err") throw new Error("Couldn't load an addon from that link");
        await new Promise((r) => setTimeout(r, 250));
      }
      throw new Error("The addon didn't answer");
    },
    async updateSettings({ changes }) {
      const ctx = await core().getState("ctx");
      const settings = (ctx && ctx.profile && ctx.profile.settings) || {};
      await core().dispatch({ action: "Ctx", args: { action: "UpdateSettings", args: Object.assign({}, settings, changes) } });
      push("ctx");
    },
    // (token: what link.stremio.com hands the TV once a phone has said yes to its code)
    async signIn({ email, password, token }) {
      const who = token ? { type: "LoginWithToken", token } : { type: "Login", email, password };
      await core().dispatch({ action: "Ctx", args: { action: "Authenticate", args: who } });
    },
    async signOut() {
      // (Vera: from now nothing the app records belongs to the account signing out, REV 65 review)
      try { window.__veraProblemAccount?.(""); } catch (_) { /* an older app */ }
      try { window.__dxbi?.phone?.veraSignOut?.(); } catch (_) { /* Vera: REV 88 */ }
      ++veraPlaybackRequest;
      veraSearchReady = veraSearchLatest = null;
      veraRulesSnapLast = null;
      veraAddonsSnapLast = null;
      send({ type: "state", field: "search", data: null });
      send({ type: "addons", data: null });
      send({ type: "rules", data: null });
      try {
        await core().dispatch({ action: "Ctx", args: { action: "Logout" } });
      } catch (err) {
        try { window.__veraProblemAccount?.(window.veraLog?.account?.() || ""); } catch (_) { /* an older app */ }
        throw err;
      }
    },
    // (veraCastAuto: Vera picked the stream for the TV, so the viewer isn't asked for the subtitles either)
    async play({ link, fromStart, nextToken, target, viewer, savedReplay, veraCastAuto, manual }) {
      if (!/^#\/player\//.test(link || "")) throw new Error("not a player link");
      if (viewer != null && viewer !== window.__dxbi?.veraViewer?.()) return false;
      if (window.__dxbiTv.playCalledOff(nextToken)) return false;
      if (savedReplay && !window.__dxbiTv.canReplaySaved()) return false;
      const request = ++veraPlaybackRequest;
      const who = window.__dxbi?.veraViewer?.();
      const verdict = await veraAdultStartVerdict(window.__dxbi, link, { ms: playCheckMs });
      if (request !== veraPlaybackRequest || who !== window.__dxbi?.veraViewer?.() || window.__dxbiTv.playCalledOff(nextToken) ||
          (savedReplay && !window.__dxbiTv.canReplaySaved())) return false;
      if (verdict !== "allow") return veraAdultDenial(verdict);
      link = window.__dxbiTv.playHash(link);
      window.__dxbiTv.playRoute(link, nextToken, target, savedReplay, { fromStart: !!fromStart, resume: null, ...(typeof manual === "boolean" ? { manual } : {}), ...(target === "Cast" && veraCastAuto === true ? { veraCastAuto: true } : {}) });
      return true;
    },
    async veraResume({ link, type, id, nextToken, viewer = window.__dxbi?.veraViewer?.(), videoId }) {
      const superseded = { ok: false, routeBad: false, superseded: true };
      const trace = (answer, why, remote = false) => {
        try {
          const vid = String(videoId || id || "").slice(0, 60);
          const outcome = answer.ok ? "launch" : answer.superseded ? "superseded" : answer.handled ? "fallback" : "routeBad";
          window.__dxbi?.note?.(`[vera:resume] ${JSON.stringify({ step: "engine", id: vid, outcome, why })}`);
          if (remote) window.veraLog?.add?.("player", "resume", { title: vid, pickHow: "resume", pickReason: why });
        } catch (_) { /* a diagnostic never stands in the way */ }
        return answer;
      };
      if (!/^#\/player\//.test(link || "")) return trace({ ok: false, routeBad: true }, "corrupt");
      if (viewer == null || viewer !== window.__dxbi?.veraViewer?.()) return trace(superseded, "superseded", true);
      if (window.__dxbiTv.playCalledOff(nextToken)) return trace(superseded, "superseded", true);
      if (typeof window.__dxbiTv.playRoute !== "function") return trace({ ok: false, routeBad: true }, "none");
      link = window.__dxbiTv.playHash(link);
      const request = ++veraPlaybackRequest;
      window.__dxbiTv.clearResume?.();
      const accountGen = window.__dxbi?.veraResumeGeneration?.();
      try { window.__dxbi?.phone?.veraCalledOff?.(); } catch (_) { /* nothing was kept */ }
      const from = (window.location || location).hash;
      // (P0-A #3: a plugin without the check never plays a route unchecked: the app falls back to the usual pick)
      const hidden = typeof window.__dxbi?.phone?.veraLinkHidden === "function"
        ? await window.__dxbi.phone.veraLinkHidden(link, videoId, { type, id })
        : "transient";
      if (request !== veraPlaybackRequest || viewer !== window.__dxbi?.veraViewer?.() ||
          accountGen !== window.__dxbi?.veraResumeGeneration?.() || from !== (window.location || location).hash) return trace(superseded, "superseded");
      if (window.__dxbiTv.playCalledOff(nextToken)) return trace(superseded, "superseded");
      const resume = { link, type, id, videoId, nextToken, viewer, ...(accountGen == null ? {} : { accountGen }) };
      if (hidden === "settings" || hidden === "transient") {
        window.__dxbiEngine.veraResumeFailed({ ...resume, transient: true });
        return trace({ ok: false, routeBad: false, handled: true, ...(hidden === "transient" ? { transient: true } : {}) }, hidden);
      }
      if (hidden) { window.__dxbiEngine.veraResumeFailed(resume); return trace({ ok: false, routeBad: true, handled: true }, "routeBad"); }
      window.__dxbiTv.playRoute(link, nextToken, undefined, undefined, { fromStart: false, resume });
      return trace({ ok: true }, "ok");
    },
    // dx.bi's own features (window.__dxbi)
    async dx({ method, args, viewer }) {
      const path = String(method || "").split(".");
      const veraUntil = Date.now() + 15000;
      const signedIn = () => { try { return JSON.parse(localStorage.getItem("profile")).auth.user._id || ""; } catch (_) { return ""; } };
      const asker = viewer != null && !window.__dxbi ? signedIn() : "";
      if (!window.__dxbi) {
        // Guard typeof so legacy sliced VM tests that eval `dx` alone still fall back to polling.
        if (typeof veraDxbiReady !== "undefined") {
          let timer;
          await Promise.race([
            veraDxbiReady,
            new Promise((r) => { timer = setTimeout(r, Math.max(0, veraUntil - Date.now())); }),
          ]);
          clearTimeout(timer);
        } else {
          while (!window.__dxbi && Date.now() < veraUntil) await new Promise((r) => setTimeout(r, 50));
        }
      }
      if (!window.__dxbi || Date.now() > veraUntil) throw new Error(`dx.bi didn't load in time for ${method}`);
      let owner = window.__dxbi;
      for (const part of path.slice(0, -1)) owner = owner && owner[part];
      const fn = owner && owner[path[path.length - 1]];
      if (typeof fn !== "function") throw new Error(`dx.bi has no ${method}`);
      const checkViewer = () => {
        if (viewer != null && window.__dxbi?.veraViewer?.() !== viewer) throw new Error("Profile changed");
      };
      checkViewer();
      // (two accounts can both have a viewer "main")
      if (asker && signedIn() !== asker) throw new Error("Profile changed");
      const account = window.__dxbi.veraResumeGeneration?.();
      if (viewer != null && !(await veraProfileSettled())) throw new Error("Profile changed");
      checkViewer();
      if (viewer != null && account !== window.__dxbi.veraResumeGeneration?.()) throw new Error("Profile changed");
      const work = fn.apply(owner, args || []);
      window.__dxbi.veraPageLoads?.(method, work);
      const result = await work;
      checkViewer();
      veraRulesChanged();
      const phone = veraPhone();
      const list = VERA_LISTS[method];
      const visible = list && phone && typeof phone.veraKeep === "function" && result != null ? await list(result, (items, type) => phone.veraKeep(items, type)) : result;
      checkViewer();
      return visible;
    },
    route() { return window.location.hash; },
    veraPing({ ms }) { return { paused: window.veraLog?.pausedOf?.(Number(ms) || 0) || 0 }; },
    veraTimings({ list, account, id, notes }) { return !!window.veraLog?.timedBatch?.(list, account, id, notes); },
    resumeSync() { return runResumeSync(); },
    go({ hash }) {
      if (!/^#\//.test(hash || "")) throw new Error("not a page address");
      // Vera: as the page starts, the app parks it. A playback being picked up (playback.js resumePlayback: Android closed
      // Vera or restarted the page meanwhile) has it at the player's address by then: moved away, its place was lost
      if (hash === "#/dxbi" && window.__veraBridge?.tv?.holdsPage?.()) return;
      ++veraPlaybackRequest;
      window.location.hash = hash;
    },
    async settings() { await veraPlugin; return window.__dxbiTv && window.__dxbiTv.settings ? window.__dxbiTv.settings() : []; },
    async saveSetting({ key, value }) { await window.__dxbiTv.saveSetting(key, value); },
  };

  // Vera (REV 67): a title marked watched or not, for the problem log
  function veraOwner() { return { viewer: window.__dxbi?.veraViewer?.() || "", account: window.veraLog?.account?.() ?? "" }; }
  function veraStill(owner) { const cur = veraOwner(); return cur.viewer === owner.viewer && cur.account === owner.account; }
  // Asked right before each write to the library: still the viewer who asked ([viewer], from an app that names one), and
  // Stremio isn't on someone else's profile. Throws when not: nothing after it is written (PlaybackProgressSpec, markEach)
  function veraMarker(viewer) {
    const now = () => window.__dxbi?.veraViewer?.() || "";
    const who = viewer ?? now();
    coreProfile.look();
    return () => {
      if (now() !== who || !coreProfile.settled(window.__dxbi?.veraViewerProfile?.())) throw new Error("Profile changed");
    };
  }
  function veraLogMark(value, id, owner) {
    try {
      if (id && veraStill(owner)) window.veraLog?.add("library", value ? "watched" : "unwatched", { title: id, account: owner.account });
    } catch (_) { /* only the log */ }
  }
  const engine = (window.__dxbiEngine = {
    veraRepush(fields) { for (const f of Array.isArray(fields) ? fields : [...watched]) push(f); },
    veraViewOf(field, state) { return view(field, state); },
    veraVerdict(type, id) { const phone = veraPhone(); return phone ? phone.veraVerdict(type, id) : null; },
    veraPushRules: pushRules,
    veraSynced(keys) {
      const list = (Array.isArray(keys) ? keys : []).filter((k) => typeof k === "string" && /^(forYou|veraMoods):[\w-]{1,40}$/.test(k)).slice(0, 20);
      if (list.length) send({ type: "event", event: "VeraSynced", args: { keys: list } });
    },
    veraPushAddons: pushAddonsFromCore,
    veraResendSideChannels() {
      veraRulesSnapLast = null;
      veraAddonsSnapLast = null;
      pushRules(true);
      pushAddonsFromCore(true);
    },
    resumeSync: runResumeSync,
    async handle({ id, op, args, at }) {
      try { window.veraLog?.arrived?.(at); } catch (_) { /* only the log */ }
      const timed = op !== "veraTimings" && op !== "veraPing";
      const startedAt = globalThis.performance?.now?.();
      let finishTiming;
      try { if (timed) finishTiming = window.veraLog?.startOperation?.(op, args); } catch (_) { /* only the log */ }
      let failure;
      try {
        if (op !== "veraPing") await coreReady;
        if (!ops[op]) throw new Error(`unknown op ${op}`);
        const data = await ops[op](args || {});
        if (id) send({ type: "reply", id, ok: true, data: data === undefined ? null : data });
      } catch (err) {
        failure = err || {};
        if (id) send({ type: "reply", id, ok: false, error: String((err && err.message) || err) });
      } finally {
        try { if (finishTiming) finishTiming(failure); else if (timed) window.veraLog?.endedOperation?.(op, args, startedAt, failure); } catch (_) { /* only the log */ }
      }
    },
    views,
    veraPickFailed(videoId) { send({ type: "event", event: "VeraPickFailed", args: { videoId: videoId || "" } }); },
    veraResumeFailed(r) {
      send({
        type: "event",
        event: "VeraResumeFailed",
        args: {
          type: r?.type || "",
          id: r?.id || "",
          videoId: r?.videoId,
          viewer: r?.viewer,
          nextToken: r?.nextToken || 0,
          link: r?.link,
          ...(r?.transient ? { transient: true } : {}),
        },
      });
    },
    // The player closed (dxbi-tv.js): the title's page moves on to the episode it was on, or to the one after it
    async afterPlaying(videoId, finished, title) {
      try {
        await coreReady;
        let s = await core().getState("meta_details");
        // (Play Next finds its stream on the title's page, and Stremio unloads that title once the page is left: its
        // details are asked for again, or the phone's page would have none. A film has no next one, and its video is
        // the title itself.)
        if (title?.type && title.id && title.id !== videoId && s && !s.selected) {
          const request = (resource, id) => ({ resource, type: title.type, id, extra: [] });
          await veraShowAfterPlaying({ metaPath: request("meta", title.id), streamPath: finished ? null : request("stream", videoId), guessStream: false });
          for (let i = 0; finished && i < 40; i++) {
            s = await core().getState("meta_details");
            const type = s?.metaItem?.content?.type;
            if (s?.selected?.metaPath?.id !== title.id || type === "Ready" || type === "Err") break;
            await new Promise((r) => setTimeout(r, 250));
          }
        }
        const meta = s && s.metaItem && s.metaItem.content;
        const sel = s && s.selected;
        if (!meta || meta.type !== "Ready" || !sel || !sel.metaPath) return;
        const videos = meta.content.videos || [];
        const i = videos.findIndex((v) => v.id === videoId);
        if (i < 0 || videos[i].season == null) return;
        const ts = Date.now();
        const out = (v) => !v.released || Date.parse(v.released) <= ts;
        const target = finished ? videos.slice(i + 1).find((v) => v.season > 0 && out(v)) : videos[i];
        log?.info?.("[dx.bi engine] after playing", videoId, finished, "→", target && target.id, "(picked:", sel.streamPath && sel.streamPath.id, ")");
        if (!target || (sel.streamPath && sel.streamPath.id === target.id)) return;
        const streamPath = { resource: "stream", type: sel.metaPath.type, id: target.id, extra: [] };
        await veraShowAfterPlaying({ metaPath: sel.metaPath, streamPath, guessStream: false });
      } catch (err) {
        log?.warn?.("[dx.bi engine] couldn't pick the next episode", err);
      }
    },
  });

  const safeResumeSync = initialSharedResumeSync || (() => runResumeSync());
  window.__veraBridge = Object.assign(window.__veraBridge || { version: BRIDGE_VERSION }, {
    engine,
    resumeSync: safeResumeSync,
  });
  window.__veraResumeSync = safeResumeSync;

  coreReady.then(() => send({ type: "ready" }));

  return engine;
}
  /* VERA:MODULE vera/bridge/entries/mobile-engine.js */
// dx.bi — Copyright (C) 2026 dx.bi. GNU General Public License, version 3 or later (see LICENSE).
// Bundled entry for mobile/dxbi-engine.js (Android Phone & iOS).
// Source of truth lives in vera/bridge/{contract,views,engine-rpc}.js.
// Subscribes to dxbi-tv.js's DOCUMENT_START window.__veraOnCoreEvent hub without redefining window.onCoreEvent.

(function () {
  "use strict";
  if (window.__dxbiEngine) return;
  const TOKEN = "__DXBI_TV_TOKEN__";
  const bridge = window.DxbiTV;
  if (!bridge || !bridge.engine) return;

  const send = (message) => {
    try {
      bridge.engine(TOKEN, JSON.stringify(message));
    } catch (err) {
      console.warn("[dx.bi engine] send failed", err);
    }
  };

  const coreReady = window.__veraBridge && window.__veraBridge.coreReady ? window.__veraBridge.coreReady : null;
  createEngineRpc({ win: window, send, coreReady });
})();
})();
