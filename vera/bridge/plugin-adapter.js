// Injectable Plugin & Engine Adapter for vera/bridge/playback.js.
// Centralizes all window.__dxbi, window.__dxbi.phone, window.__dxbiEngine, window.veraLog, and
// window.__veraSaved interactions behind cohesive sub-capabilities so playback.js stays decoupled
// and tests can supply a fake adapter.

import { veraAdultStartVerdict } from "../core/adult-safety.js";

export function createPluginAdapter({ win: window = globalThis } = {}) {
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
    // (what a slow connection can be offered: the player's own list, not the Quality menu's)
    lighter: (videoId, hash) => window.__dxbi?.veraLighterStreams?.(videoId, hash) || [],
    order: (videoId) => window.__dxbi?.veraStreamOrder?.(videoId) || [],
    mirrors: (videoId, link, opts) => (
      typeof window.__dxbi?.veraStreamMirrors === "function"
        ? (opts === undefined ? window.__dxbi.veraStreamMirrors(videoId, link) : window.__dxbi.veraStreamMirrors(videoId, link, opts)) || []
        : []
    ),
    mirrorMap: (videoId, links, opts) => (
      typeof window.__dxbi?.veraStreamMirrorMap === "function"
        ? (opts === undefined ? window.__dxbi.veraStreamMirrorMap(videoId, links) : window.__dxbi.veraStreamMirrorMap(videoId, links, opts)) || {}
        : {}
    ),
    traits: (videoId, links) => window.__dxbi?.veraStreamTraits?.(videoId, links) || {},
    rates: (videoId, links) => window.__dxbi?.veraStreamRates?.(videoId, links) || {},
    traitsOfLabel: (label) => {
      try { return window.__dxbi?.veraTraitsOfLabel?.(label) || []; } catch (_) { return []; }
    },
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
    // The watch diary's input (vera/stats/recorder.js). Nothing calls these yet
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
