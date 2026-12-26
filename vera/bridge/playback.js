// Playback Handoff Orchestrator for Android TV, Android Phone, and iOS.
// Composes playback-session (single lifecycle state machine) with internal playback modules:
// media-intercept, subtitles, stream-resolve, payload, party-video, and retry-close.

import { PLUGIN_FILENAME } from "./plugin-loader.js";
import { createPlaybackSession, veraRouteVideoId } from "./playback-session.js";
import { createPluginAdapter } from "./plugin-adapter.js";
import { installMediaInterception } from "./playback/media-intercept.js";
import { createSubtitleHelper } from "./playback/subtitles.js";
import { veraAudioKind, veraSubtitleStartOf } from "../playback/subtitle-start.js";
import {
  createStreamResolver,
  linkedStream,
  selectsLinkedStream,
  selectsLinkedTitle,
} from "./playback/stream-resolve.js";
import {
  createPayloadHelper,
  describeStream,
  isAiredNext,
  nextLink,
} from "./playback/payload.js";
import { createPartyController } from "./playback/party-video.js";
import { createCoreProfile } from "./playback/core-profile.js";
import { createRetryCloseController } from "./playback/retry-close.js";

export function createPlaybackHandoff({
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
  win: window = globalThis,
  doc: document = window.document,
  loc: location = window.location,
  hist: history = window.history,
  nav: navigator = window.navigator,
} = {}) {
  const native = host.native;
  const bridge = host.raw;
  const PHONE = host.capabilities.phone;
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

  // Asked right before every write to Stremio's core: [playback]'s viewer is still the one here, in Vera and in the core
  // (PlaybackProgressSpec.lean, mayWrite)
  const coreProfile = createCoreProfile({ core, onCoreEvent: hub.onCoreEvent, changed: settleWrites });
  const heldTicks = new WeakMap();
  let heldClose = null;
  const profilePending = () => !!api.viewer.profile() && coreProfile.checking();
  const ownsPlayback = (playback) => playback.viewer === veraViewerAt() &&
    (playback.accountGen == null || playback.accountGen === api.viewer.resumeGeneration());

  function settleWrites() {
    const active = session.getActive();
    if (active && !session.isRestoring() && !profilePending()) {
      const tick = heldTicks.get(active);
      heldTicks.delete(active);
      if (tick && mayWrite(active) && location.hash === active.hash) tv.onProgress(...tick);
    }
    if (heldClose && (active !== heldClose.playback || location.hash !== active.hash || !ownsPlayback(active) || !profilePending())) {
      const { resolve } = heldClose;
      heldClose = null;
      resolve();
    }
  }

  function waitToWrite(playback) {
    return new Promise((resolve) => {
      heldClose?.resolve();
      heldClose = { playback, resolve };
    });
  }
  function mayWrite(playback) {
    return ownsPlayback(playback) && coreProfile.settled(api.viewer.profile());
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

  // What a play that came to nothing was asked over, while it may still be playing (gone once the next one shows)
  const behind = new WeakMap();

  function nativePlaybackId() {
    try { return JSON.parse(native.activePlayback?.() || "null")?.playbackId; }
    catch (_) { return undefined; }
  }

  function nativePredecessor(previous, playbackId = nativePlaybackId()) {
    for (let candidate = previous; playbackId && candidate; candidate = behind.get(candidate)) {
      if (candidate.playbackId === playbackId) return candidate;
    }
    return null;
  }

  // A play came to nothing (turned down by the app, called off, or its stream didn't load) and [playing] still plays
  // natively, for the viewer who is here: the page is its again, or its place and how it ends would be lost
  // (PlaybackProgressSpec.lean, afterB). More than one unconfirmed hand-off can sit in front of it.
  function takeUpAgain(previous) {
    const playing = nativePredecessor(previous);
    if (!playing || playing.pending || playing.veraClosed || playing.partyRoute || playing.viewer !== veraViewerAt()) return null;
    if (!coreProfile.checking() && !mayWrite(playing)) return null;
    behind.delete(playing);
    session.beginRestoring(playing);
    playing.veraLastTick = null;
    playing.playingSince = 0;
    pageBackTo(playing).catch((err) => console.warn("[Vera] couldn't go back to what still plays", err));
    return playing;
  }

  // (its place is told again once Stremio's core has its video: until then it would land on the other title)
  async function pageBackTo(playing) {
    const deadline = Date.now() + 15000;
    let there = false;
    while (Date.now() < deadline && session.isActive(playing)) {
      if (location.hash === playing.hash) {
        const selected = (await playerState(deadline))?.selected;
        there = !playing.videoId || selected?.streamRequest?.path?.id === playing.videoId;
        if (there) break;
      }
      await new Promise((r) => setTimeout(r, 250));
    }
    if (there) await coreProfile.wait();
    if (!session.isActive(playing)) return;
    if (!there || (!profilePending() && !mayWrite(playing))) {
      session.clearActive();
      closeRoutePlayback(playing);
      if (location.hash === playing.hash) goBack();
      return;
    }
    silenceWebPlayer();
    session.finishRestoring();
    settleWrites();
    tv.partyVideo = new NativeVideo(playing.playbackId, playing.hash, playing.videoId);
    resetPartySeen();
    startPartyPoll();
    if (!playing.hasNextSent) checkLateNext(playing, { poll: true });
    tv.playerClosed();
  }

  // The app turned [refused] down after the page had handed it over
  function handOverRefused(refused) {
    const previous = behind.get(refused);
    behind.delete(refused);
    const playing = takeUpAgain(previous);
    if (!playing || location.hash === playing.hash) return;
    if (location.hash === refused.hash) goBack();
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
    profileSettings,
    playerState,
    pluginName: PLUGIN_FILENAME,
    isPhone: PHONE,
    loc: location,
    hist: { back: goBack },
    win: window,
  });

  const { closeHandoff } = createRetryCloseController({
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
    stopPartyPoll,
    discardNextRoute,
    startHandoff,
    nextLink,
    isAiredNext,
    mayWrite,
    ownsPlayback,
    profilePending,
    waitToWrite,
    handOverRefused,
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
      adultOn: api.viewer.adultOn(),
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
      accountGen: api.viewer.resumeGeneration(),
      nextToken: launch.nextToken,
      requestToken: launch.nextToken,
      ...(launch.target !== undefined ? { target: launch.target } : {}),
      ...(launch.veraCastAuto === true ? { veraCastAuto: true } : {}),
      ...(launch.savedReplay !== undefined ? { savedReplay: launch.savedReplay } : {}),
      ...(launch.resume ? { resume: launch.resume } : {}),
      startZero: launch.startZero,
      manual: launch.manual,
      adultOn: launch.adultOn ?? api.viewer.adultOn(),
      automaticRetry: launch.automaticRetry,
      savedClean: launch.savedClean,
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
    pending.previousPlaybackId = (nativePredecessor(pending.previousPlayback) || pending.previousPlayback)?.playbackId || "";
    pending.endCover = () => {
      const token = pending.nextToken;
      pending.nextToken = 0;
      if (pending.refused) {
        if (token && native?.veraNextRefused?.(token, pending.refused)) return;
        toast(pending.refused === "deny" ? "That isn't available on this profile." : "Couldn't check that title. Try again.");
      }
      if (token) native?.veraNextEnd?.(token);
    };
    pending.cancel = () => {
      pending.dismissTorrent?.();
      pending.endCover();
    };
    session.beginPrepare(pending);
    settleWrites();
    const sameAccount = () => pending.resume?.accountGen == null || pending.resume.accountGen === api.viewer.resumeGeneration();
    const current = () => session.isActive(pending) && !pending.veraNextCancelled && location.hash === hash &&
      ownsPlayback(pending) && sameAccount() && (!pending.partyWanted || pending.partyWanted());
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
        }
        if ((owned || pending.cameToNothing) && !session.getActive() && location.hash === hash) takeUpAgain(pending.previousPlayback);
        if (owned && location.hash === hash && session.getActive()?.hash !== hash) goBack();
        if (pending.previousPlaybackId && !session.getActive()) {
          native.control?.({ cmd: "close", playbackId: pending.previousPlaybackId });
        }
      }
    }
  }

  async function prepareHandoff(hash, pending, current, viewerAt) {
    coreProfile.watch();
    const profilePromise = Promise.resolve().then(() => profileSettings());
    profilePromise.catch(() => {});
    const linked = await linkedStream(hash);
    if (!current()) return;
    const linkedTitle = hash.split("?")[0].split("/").slice(5, 8).map((part) => {
      try { return decodeURIComponent(part); } catch (_) { return part; }
    });
    const readyWait = await waitForPlayerReady(hash, linked, linkedTitle, current, pending);
    if (!readyWait || !current()) return;
    let { state } = readyWait;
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
    const stream = state.selected.stream || {};
    const resolved = await resolveStreamUrl(hash, state, stream, linked, linkedTitle, pending, current, readyWait);
    if (!resolved || !current()) return;
    state = resolved.state;
    const { url, readyUrl, torrent } = resolved;

    const meta = state.metaItem && state.metaItem.type === "Ready" ? state.metaItem.content : (state.metaItem && state.metaItem.content) || {};
    const videoId = state.selected.streamRequest && state.selected.streamRequest.path && state.selected.streamRequest.path.id;
    const video = (meta.videos || []).find((v) => v.id === videoId);
    const lib = state.libraryItem && state.libraryItem.state;
    const resumeMs = lib && lib.video_id === videoId && Number(lib.timeOffset) >= 1000 ? Number(lib.timeOffset) : 0;
    const switched = pending.switched;
    const spare = session.getSpareStart();
    if (!pending.resume && spare && spare.videoId === videoId && spare.viewer === pending.viewer && spare.until > Date.now()) {
      pending.automaticRetry = true;
    }
    const startZero = session.shouldStartAtZero({ pending, videoId, viewer: pending.viewer });
    const veraStart = switched && switched.ms >= 0 ? switched.ms : startZero ? 0 : session.takeSpareStart({ pending, videoId, viewer: pending.viewer });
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
    const subtitlesReady = async () => {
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
    if (!current()) return;
    while (pending.automaticRetry && current() && profilePending()) await waitToWrite(pending);
    if (!current()) return;
    // A known approval is fast. A raw player route, or one whose approval expired, uses the title already loaded.
    const settingTurnedOff = pending.adultOn && !api.viewer.adultOn();
    if ((api.streams.hasLinkVerdict() && api.streams.linkHolds(hash) !== true) || settingTurnedOff) {
      const verdict = await api.streams.linkVerdict(hash, { meta });
      if (!current()) return;
      const approved = verdict === "allow" && api.streams.linkHolds(hash) !== false;
      if (!approved && !(pending.savedClean && verdict === "unavailable")) {
        pending.transient = true;
        pending.refused = verdict === "deny" ? "deny" : "unavailable";
        return;
      }
    }

    if (pending.automaticRetry && (navigator?.onLine === false || !mayWrite(pending))) return;

    session.promotePlaying(nextHandoff);
    pending.prepared = nextHandoff;
    if (pending.previousPlayback) {
      if (pending.previousPlayback.playbackId === nativePlaybackId()) behind.delete(pending.previousPlayback);
      behind.set(nextHandoff, pending.previousPlayback);
    }
    tv.partyVideo = new NativeVideo(playback.playbackId, hash, videoId);
    resetPartySeen();
    note(`playing in dx.bi's player: ${describeStream(stream, url, torrent, headers)}`);
    native.play(JSON.stringify(playback));
    pending.launched = true;
    if ((typeof __VERA_TARGET__ === "undefined" || __VERA_TARGET__ !== "desktop") && pending.resume) {
      api.resume.playing(videoId, hash, { state, playbackId: playback.playbackId, viewer: pending.viewer });
    }
    startPartyPoll();
    if (!playback.next) checkLateNext(nextHandoff, { poll: true });
    const stillPlaying = () => {
      const active = session.getActive();
      return !!(active && !active.veraClosed && active.playbackId === playback.playbackId && location.hash === hash && viewerAt() === pending.viewer);
    };
    attachLateEnrichment({
      playback, hash, videoId, viewer: pending.viewer, skipType, skipMetaId,
      nativeSkips, needAsyncSkips, subtitles, subtitleLanguage, veraSubtitleLanguage2, subCounts, stillPlaying,
    });
  }

  tv.onProgress = (timeMs, durationMs, paused, playbackId, creditsAtSec, seek = false) => {
    const active = session.getActive();
    if (!active || active.pending || !playbackId || active.playbackId !== playbackId ||
        active.hash !== location.hash || !ownsPlayback(active)) return;
    if (session.isRestoring() || profilePending()) {
      heldTicks.set(active, [timeMs, durationMs, paused, playbackId, creditsAtSec, seek]);
      return;
    }
    if (!mayWrite(active)) return;
    if (typeof creditsAtSec === "boolean") { seek = creditsAtSec; creditsAtSec = 0; }
    const playingSince = active.playingSince || 0;
    const now = Date.now();
    if (!paused && playingSince && now - playingSince < 15000) {
      api.diagnostics.statsPlayed((now - playingSince) / 1000);
      active.veraPlayedMs = (active.veraPlayedMs || 0) + (now - playingSince);
    }
    active.playingSince = paused ? 0 : now;
    silenceWebPlayer();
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
    }
  };

  let claimedClose = null;
  function pendingClose() {
    return native.peekPendingClose ? native.peekPendingClose() : native.takePendingClose();
  }

  tv.playerClosed = () => {
    if (session.isRestoring()) return;
    const raw = pendingClose();
    if (raw && raw !== claimedClose) return claimClose(raw);
  };

  // Claim and handle the route now. Android keeps the close through a WebView restart until processing finishes.
  function claimClose(raw, info) {
    claimedClose = raw;
    let work;
    try {
      work = finishClose(info ?? JSON.parse(raw));
    } catch (err) {
      console.warn("[dx.bi TV] couldn't read how the player closed", err);
    }
    return Promise.resolve(work).finally(() => {
      native.ackPendingClose?.(raw);
      if (claimedClose === raw) claimedClose = null;
    });
  }

  function finishClose(c) {
    const active = session.getActive();
    if (!PHONE && active && active.playbackId === c.playbackId) active.veraNativePlayedMs = c.veraNativePlayedMs;
    if (c.creditsAt > 0 && active && active.playbackId === c.playbackId) active.veraPlayerCreditsAt = c.creditsAt;
    if (active && active.playbackId === c.playbackId) active.veraAtZero = c.veraAtZero === true;
    const veraResumed = active?.playbackId === c.playbackId
      ? active.veraResume || session.takePendingResume(c.hash) || veraRestoreResume(active, c)
      : null;
    return closeHandoff(c.timeMs, c.durationMs, c.ended, c.error, c.next, c.veraSwitch, veraResumed, c.hash, c.playbackId, c.veraFailed, c.veraRendered, c.veraLogCode, c.nextToken || 0, c.veraTarget);
  }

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
          const playing = previous?.previousPlayback || behind.get(previous);
          closeRoutePlayback(takeUpAgain(playing) ? { ...previous, previousPlaybackId: "" } : previous);
        }
      }
      if (!PHONE) api.diagnostics.tv2Finding(false);
      if (cancelledHash && location.hash === cancelledHash && session.getActive()?.hash !== cancelledHash) goBack();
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
    behind.delete(active);
    if (!PHONE) api.diagnostics.tv2Finding(false);
  };

  // Restore active/closed playback if Android restarted the WebView while a video played.
  async function resumePlayback() {
    let target = null;
    try {
      const active = native.activePlayback();
      const closed = active ? null : pendingClose();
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
      veraTried: info.veraTried || [],
      started: Date.now(),
      resumed: true,
      veraResumeCarried: veraCarried && typeof veraCarried === "object" ? veraCarried : null,
    };
    session.beginRestoring(restored);
    coreProfile.watch();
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
      settleWrites();
      if (closed) {
        stopPartyPoll();
        told = claimClose(closed, info);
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
    settleWrites();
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
