// Automatic stream retry, Continue Watching verification, and the 5-step closeHandoff state machine.

import {
  VERA_MIRROR_WAIT_MS,
  VERA_OFFER_ELSEWHERE,
  classifyCloseOutcome,
  isDecoderFailure,
  isMirrorRetryCode,
  matchesNextDetail,
  mirrorRetryLinks,
  narrowRetryFailure,
  orderRetryStreams,
  parseDetailRoute,
  retryStart,
  shouldCheckContinueWatching,
  veraDetailRouteForPlayer,
  veraFinished,
} from "../playback-session.js";
import { createCoreWaiter, linkedStream } from "./stream-resolve.js";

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
export async function veraRetryStream(playback, check, current, { failureCode = "", checkMirror = null } = {}) {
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

export function createRetryCloseController({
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
