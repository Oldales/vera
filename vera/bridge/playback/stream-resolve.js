// Stream link decoding, transport classification, Core player wait, streaming server probes, and URL resolution.

export async function linkedStream(hash) {
  try {
    const encoded = hash.split("?")[0].split("/")[2];
    const bytes = Uint8Array.from(atob(decodeURIComponent(encoded)), (ch) => ch.charCodeAt(0));
    return JSON.parse(await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate"))).text());
  } catch (_) {
    return null;
  }
}

export function selectsLinkedStream(selected, linked) {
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

export function selectsLinkedTitle(selected, [type, metaId, videoId]) {
  const meta = selected?.metaRequest?.path;
  const video = selected?.streamRequest?.path;
  return (!meta || ((!type || meta.type === type) && (!metaId || meta.id === metaId))) &&
    (!video || !videoId || video.id === videoId);
}

// Stream transport classification helpers (P4-1 / P6-4b)
export const isArchiveOrNzb = (s) => !!(s && (
  (Array.isArray(s.rarUrls) && s.rarUrls.length > 0) ||
  (Array.isArray(s.zipUrls) && s.zipUrls.length > 0) ||
  (Array.isArray(s["7zipUrls"]) && s["7zipUrls"].length > 0) ||
  (Array.isArray(s.tgzUrls) && s.tgzUrls.length > 0) ||
  (Array.isArray(s.tarUrls) && s.tarUrls.length > 0) ||
  s.nzbUrl ||
  (Array.isArray(s.nzbUrls) && s.nzbUrls.length > 0)
));

export const hasResponseProxyHeaders = (s) => {
  const r = s && s.behaviorHints && s.behaviorHints.proxyHeaders && s.behaviorHints.proxyHeaders.response;
  return !!(r && typeof r === "object" && Object.keys(r).length > 0);
};

export const isDirectHttp = (u) => typeof u === "string" && /^https?:\/\//i.test(u);
export const isFtp = (u) => typeof u === "string" && /^ftps?:\/\//i.test(u);
export const isMagnet = (u) => typeof u === "string" && /^magnet:/i.test(u);
export const isTorrent = (s) => !!(s?.infoHash && (!s.url || isMagnet(s.url)));
export const requiresServer = (s) => !!(s && (isFtp(s.url) || isArchiveOrNzb(s)));
export const wantsServer = (s) => isTorrent(s) || hasResponseProxyHeaders(s) || requiresServer(s);

export function createCoreWaiter(modelName, win = globalThis) {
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

export function createStreamResolver({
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
