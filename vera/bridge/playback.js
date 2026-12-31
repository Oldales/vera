// Playback Handoff Orchestrator for Android TV, Android Phone, and iOS.
// Composes playback-session (single lifecycle state machine) with internal playback modules:
// media-intercept, subtitles, stream-resolve, payload, next-prepared, party-video, and retry-close.

import { PLUGIN_FILENAME } from "./plugin-loader.js";
import { createPlaybackSession, veraOfferOf, veraRouteVideoId } from "./playback-session.js";
import { createPluginAdapter } from "./plugin-adapter.js";
import { veraAdultDenial } from "../core/adult-safety.js";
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
import { createNextPreparer } from "./playback/next-prepared.js";
import { createRetryCloseController } from "./playback/retry-close.js";
import { createPlaybackDiary } from "./playback/diary.js";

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
