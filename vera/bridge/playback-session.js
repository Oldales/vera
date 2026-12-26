// Pure Playback Session State Machine & Classifiers for Android TV, Android Phone, and iOS.
// Zero DOM/window dependencies; directly importable in Node tests and bundled into dxbi-tv.js.
// Replaces the former window-global resume and start-at-zero handoff flags.

export const VERA_CREDITS_SLACK_MS = 10000;
export const VERA_SPARE_START_ZERO_TTL_MS = 30000;

export const PLAYBACK_PHASES = Object.freeze([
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
export function veraFailOrder(next, traitsByLink, failed) {
  if (!failed || !failed.length || !traitsByLink) return next;
  const same = (link) => { const t = traitsByLink[link.split("?")[0]]; return !!t && failed.every((k) => t.includes(k)); };
  return [...next.filter((link) => !same(link)), ...next.filter(same)];
}

// After a confirmed bandwidth-bound failure, try lighter streams (<= 0.70 * failedMbps) first.
export function veraBandwidthOrder(next, ratesByLink, maxMbps) {
  if (!(maxMbps > 0) || !ratesByLink) return next;
  const light = (link) => { const r = ratesByLink[link.split("?")[0]]; return r > 0 && r <= maxMbps; };
  return [...next.filter(light), ...next.filter((link) => !light(link))];
}

export function orderRetryStreams(next, { traitsByLink, failedTraits, ratesByLink, maxRetryMbps, tried } = {}) {
  const seen = tried instanceof Set ? tried : new Set(tried || []);
  return veraBandwidthOrder(
    veraFailOrder(next || [], traitsByLink, failedTraits),
    ratesByLink,
    maxRetryMbps,
  ).filter((link) => /^#\/player\//.test(link) && !seen.has(link.split("?")[0]));
}

export function narrowRetryFailure(closing, { veraFailed, traitsOfLabel } = {}) {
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
export const VERA_OFFER_ELSEWHERE = (() => {
  if (typeof __VERA_TARGET__ !== "undefined" && __VERA_TARGET__ === "tv") return new Set();
  const VERA_OFFER_ELSEWHERE = new Set(["ERROR_CODE_DECODER_INIT_FAILED", "ERROR_CODE_DECODER_QUERY_FAILED", "ERROR_CODE_DECODING_FAILED",
    "ERROR_CODE_DECODING_FORMAT_UNSUPPORTED", "ERROR_CODE_DECODING_FORMAT_EXCEEDS_CAPABILITIES", "ERROR_CODE_PARSING_CONTAINER_UNSUPPORTED",
    "ERROR_CODE_PARSING_CONTAINER_MALFORMED", "ERROR_CODE_PARSING_MANIFEST_UNSUPPORTED", "ERROR_CODE_AUDIO_TRACK_INIT_FAILED"]);
  return VERA_OFFER_ELSEWHERE;
})();

export function isResumeLinkError(code, err) {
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
export function isDecoderFailure(code, err, resumed) {
  const kind = String(code || "").toUpperCase();
  if (kind) return /^ERROR_CODE_(?:DECOD|AUDIO_TRACK)/.test(kind);
  // (a container or parser that can't read the file is a broken file's, never the decoder's)
  const message = String(err?.message || err || "");
  return !!resumed && /decod|codec|audio[ _-]track|format (?:isn't|is not|not) supported|unsupported (?:\w+ )?format/i.test(message)
    && !/extractor|container|malformed|unrecognized|pars(?:e|er|ing)/i.test(message) && !isResumeLinkError(code, err);
}

// (Vera: the server said the link itself is gone or forbidden (HTTP 403, 404 or 410), not a dropped connection)
export function isGoneLinkError(code, err) {
  const text = `${code || ""} ${err?.message || err || ""}`.toUpperCase().replace(/_/g, " ");
  return /\b(?:403|404|410)\b|FORBIDDEN|NOT FOUND|\bGONE\b/.test(text);
}

export function classifyFailure({ code, message, isPhone = true, resumed = false } = {}) {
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

export function classifyCloseOutcome({ error, veraFailed, veraResumed, veraRendered, playedMs }) {
  const linkError = !!error && isResumeLinkError(veraFailed, error);
  const transient = linkError && !isGoneLinkError(veraFailed, error);
  const lateDrop = transient && !!veraRendered && playedMs >= 10000;
  const played10 = (!error || lateDrop) && !!veraRendered && playedMs >= 10000;
  const closeFailed = !!error && !lateDrop;
  const closeTransient = closeFailed && transient;
  return { linkError, transient, lateDrop, played10, closeFailed, closeTransient };
}

// Vera (REV 140): finished, as a close counts it (marked watched, Continue Watching moves on): played to the end; at
// 90% or more (Stremio's own line: past it, its core starts the episode over next time, so it must be marked too); or
// closed in the credits, or in the 10 s before them (left as they start: the credit times are a few seconds off, and
// the page's and the player's can differ, so either counts). A credits time counts only in the second half and 5 s or
// more before the end (REV 131: an end-of-file marker or one near the start would mark a barely started episode watched);
// the slack is at most 2% of the video and the close itself past half way, so a short clip isn't watched at its start.
export function veraFinished(timeMs, durationMs, ended, error, creditsAt) {
  if (error) return false;
  if (ended) return true;
  if (!(durationMs > 0) || !(timeMs > 0)) return false;
  if (timeMs >= durationMs * 0.9) return true;
  return (Array.isArray(creditsAt) ? creditsAt : [creditsAt]).some((sec) => {
    const c = Number(sec) * 1000;
    return c > durationMs * 0.5 && c <= durationMs - 5000 && timeMs > durationMs * 0.5 &&
      timeMs >= c - Math.min(VERA_CREDITS_SLACK_MS, durationMs * 0.02);
  });
}

// Pure decision helper for veraContinueCheck (REV 67 / REV 140).
export function shouldCheckContinueWatching({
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
export function veraRouteVideoId(hash) {
  const parts = String(hash || "").split("?")[0].split("/");
  if (parts[1] !== "player") return "";
  const decode = (part) => { try { return decodeURIComponent(part || ""); } catch (_) { return part || ""; } };
  return decode(parts[7]) || decode(parts[6]) || "";
}

export function veraDetailRouteForPlayer(hash) {
  const parts = String(hash || "").split("?")[0].split("/").map((p) => {
    try { return decodeURIComponent(p); } catch (_) { return p; }
  });
  if (parts[1] !== "player" || !parts[5] || !parts[6]) return "";
  const suffix = parts[7] && parts[7] !== parts[6] ? `/${encodeURIComponent(parts[7])}` : "";
  return `#/detail/${encodeURIComponent(parts[5])}/${encodeURIComponent(parts[6])}${suffix}`;
}

export function matchesNextDetail(hash, target) {
  if (!target || !target.type || !target.metaId) return false;
  const parts = String(hash || "").split("?")[0].split("/").map((p) => {
    try { return decodeURIComponent(p); } catch (_) { return p; }
  });
  return parts[1] === "detail" && parts[2] === target.type && parts[3] === target.metaId && (!parts[4] || parts[4] === target.videoId);
}

export function parseDetailRoute(hash) {
  const parts = String(hash || "").split("?")[0].split("/").map((p) => {
    try { return decodeURIComponent(p); } catch (_) { return p; }
  });
  return parts[1] === "detail" && parts[2] && parts[3]
    ? { type: parts[2], id: parts[3], videoId: parts[4] || "" }
    : null;
}

/** Where a stream that takes [closing]'s place starts: where that one got to, or, when it never got going, where it was
 *  to start. -1: nothing to go by, Stremio's saved place (PlaybackProgressSpec.lean, spareStart). */
export function spareStart(closing, timeMs = 0) {
  if (timeMs > 0) return timeMs;
  if (closing?.veraFromZero) return 0;
  return Number.isFinite(closing?.startMs) && closing.startMs > 0 ? closing.startMs : -1;
}

export function createPlaybackSession({ now = () => Date.now(), spareZeroTtlMs = VERA_SPARE_START_ZERO_TTL_MS } = {}) {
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
    manual,
    switched,
    activeHandoff,
    adultOn = false,
    automaticRetry = false,
    savedClean = false,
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
      ...(typeof manual === "boolean" ? { manual } : {}),
      adultOn,
      automaticRetry,
      savedClean,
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
        ...(typeof launch.manual === "boolean" ? { manual: launch.manual } : {}),
        adultOn: launch.adultOn,
        automaticRetry: launch.automaticRetry,
        savedClean: launch.savedClean,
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

  function carryStartOnSpare(closing, timeMs = 0, at = now()) {
    const ms = spareStart(closing, timeMs);
    spareStartFor = { videoId: closing.videoId, viewer: closing.viewer, ms, until: at + spareZeroTtlMs };
    return ms >= 0;
  }

  /** Where the spare stream of a playback that failed goes on, or -1. Asked once: it's gone afterwards. */
  function takeSpareStart({ pending, videoId, viewer, now: at = now() } = {}) {
    if (pending?.resume || !spareStartFor || spareStartFor.videoId !== videoId || spareStartFor.viewer !== viewer ||
        spareStartFor.until <= at) return -1;
    const { ms } = spareStartFor;
    spareStartFor = null;
    return ms;
  }

  function shouldStartAtZero({ pending, videoId, viewer, now: at = now() } = {}) {
    // (M5: the Restart's own request (pending.startZero), never a Resume's)
    if (pending?.resume) return false;
    if (pending?.startZero === true) {
      spareStartFor = null;
      return true;
    }
    return spareStartFor?.ms === 0 && takeSpareStart({ pending, videoId, viewer: viewer !== undefined ? viewer : (pending?.viewer ?? ""), now: at }) === 0;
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
