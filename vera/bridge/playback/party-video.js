// Watch Party stand-in NativeVideo adapter, membership poll, route-hold lifecycle, and tick/toast bridges.

export function createPartyController({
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
