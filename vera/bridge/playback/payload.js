// Playback payload construction, audio/accent enrichment, resume carry/restore, late skips/subtitles, and late next checks.
import { veraMadeIn } from "../../playback/subtitle-start.js";
import { veraAdultTitleMarked } from "../../core/adult-safety.js";

// Stream summary for problem logs: never includes host/URL.
export function describeStream(stream, url, torrent, headers) {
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

export const nextTitle = (v) => `${v.season != null ? `S${v.season} · ` : ""}E${v.episode}${v.title || v.name ? ` · ${v.title || v.name}` : ""}`;

export function nextLink(state) {
  const links = state && state.nextVideo && state.nextVideo.deepLinks;
  return links && (links.player || links.metaDetailsStreams);
}

export function isAiredNext(v) {
  if (!v || !v.id || v.upcoming) return false;
  if (!v.released) return true;
  const ts = Date.parse(v.released);
  return Number.isNaN(ts) || ts <= Date.now();
}

export function nextRouteType(target, state) {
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

export function createPayloadHelper({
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
