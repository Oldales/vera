  // Vera (REV 124): the TV's copy of the stream list the phone's title page keeps (phoneStreams), for the
  // episode or film on screen: Best match's whole order when a stream can't play (veraStreamOrder), and the
  // stream that played kept for Play and Resume next time (veraLast). Read while the title page lists its
  // streams, as Stremio drops them once the player opens; the TV's Play hands over its own read too
  const veraTvList = typeof __VERA_TARGET__ === "undefined" || __VERA_TARGET__ === "tv" ? {
    busy: false,
    pendingRead: false,
    timer: null,
    at: 0,
    seen: "",
    // The title page's streams, as the phone's phone.streams() reads them (only this episode's files, no hidden ones)
    // (H2) The second argument: veraStreamCheckOrigin() taken before [state] was awaited
    build(state) {
      const origin = arguments[1];
      const sel = state && state.selected;
      const videoId = sel && sel.streamPath && sel.streamPath.id;
      if (!videoId) return null;
      return veraStreamPicker.prepareStreams({
        state, videoId,
        type: sel.metaPath && sel.metaPath.type,
        metaId: (sel.metaPath && sel.metaPath.id) || "",
        origin, keepHidden: true, onlyThisEpisode: true, requirePlayerLink: true,
      });
    },
    // Kept as the plugin's stream list (the functions dxbi-tv.js calls check it's this video's)
    take(state, items, options) {
      if (!state || !Array.isArray(items)) return;
      phoneStreams = { items, options, library: [], state, veraPick: null };
      this.seen = "";
    },
    async options(state) {
      const [server, ctx] = await Promise.all([
        core().getState("streaming_server").catch(() => null),
        core().getState("ctx").catch(() => null),
      ]);
      const meta = state.metaItem?.content?.type === "Ready" ? state.metaItem.content.content : null;
      if (meta && typeof veraTitleCountry === "function") veraTitleCountry(meta.type, meta.id).catch(() => null);
      return {
        limit: veraPick.limit(settings.quickPlayQuality),
        fallback: settings.quickPlayFallback,
        torrents: server?.settings?.type === "Ready" || !!settings.tvTorrents,
        desiredLangs: typeof veraDesiredLangs === "function" ? veraDesiredLangs(ctx?.profile, meta) : undefined,
      };
    },
    // On a title page: read again when its streams changed (at most every 1.5 s)
    ensure() {
      if (!IN_TV || currentRoute() !== "detail") return;
      if (this.busy) { this.pendingRead = true; return; }
      if (this.timer !== null) return;
      const wait = this.at + 1500 - Date.now();
      if (wait > 0) {
        this.timer = setTimeout(() => { this.timer = null; this.ensure(); }, wait);
        return;
      }
      this.busy = true;
      this.at = Date.now();
      const route = location.hash;
      (async () => {
        const origin = typeof veraStreamCheckOrigin === "function" ? veraStreamCheckOrigin() : undefined;
        const state = await core().getState("meta_details").catch(() => null);
        const sel = state && state.selected;
        const videoId = sel && sel.streamPath && sel.streamPath.id;
        if (!videoId || location.hash !== route) return;
        const options = await this.options(state);
        if (location.hash !== route) return;
        if (sel && sel.metaPath && typeof veraStreamPicker !== "undefined") {
          await Promise.all([
            typeof veraStreamPicker.warmTitleIdentityIfNeeded === "function"
              ? veraStreamPicker.warmTitleIdentityIfNeeded({ state, type: sel.metaPath.type || "", metaId: sel.metaPath.id || "" })
              : null,
            sel.metaPath.type === "movie" && typeof veraStreamPicker.warmFilmYearIfNeeded === "function"
              ? veraStreamPicker.warmFilmYearIfNeeded({ state, type: "movie", metaId: sel.metaPath.id || "" })
              : null,
          ]);
          if (location.hash !== route) return;
        }
        const items = this.build(state, origin);
        const seen = JSON.stringify([videoId, options, items.map((x) => [x.st.deepLinks.player, x.addon, x.d])]);
        if (seen !== this.seen) {
          this.take(state, items, options);
          this.seen = seen;
        }
        // (an addon still answering: read again, as its streams can arrive without anything else on the page
        // changing, and nothing else would ask)
        if ((Array.isArray(state.streams) ? state.streams : []).some((g) => g && g.content && g.content.type === "Loading")) this.pendingRead = true;
      })().catch((err) => log("TV stream list", err && err.message)).finally(() => {
        this.busy = false;
        if (this.pendingRead) { this.pendingRead = false; this.ensure(); }
      });
    },
    // The player is opening [hash] for [videoId]: the stream it plays is kept once it has played 10 s, unless
    // Vera's own next-episode pick or a retry already said which it is
    async playing(videoId, hash, { state, automatic = false, current = () => true, refresh = true } = {}) {
      if (!IN_TV || !current()) return;
      const key = veraLast.key(hash);
      const manual = !automatic && quickPlay.veraAutoKey !== key;
      quickPlay.veraAutoKey = null;
      const p = veraLast.pending;
      if (p && p.videoId === videoId && p.item && p.item.st && p.item.st.deepLinks && veraLast.key(p.item.st.deepLinks.player) === key) return;
      const find = (ps) => ps?.state?.selected?.streamPath?.id === videoId
        ? ps.items.find((x) => veraLast.key(x.st.deepLinks.player) === key) : null;
      let item = find(phoneStreams);
      if (!item && refresh) {
        const origin = typeof veraStreamCheckOrigin === "function" ? veraStreamCheckOrigin() : undefined;
        const details = await core().getState("meta_details").catch(() => null);
        if (!current()) return;
        if (details?.selected?.streamPath?.id === videoId) {
          const options = await this.options(details);
          if (!current()) return;
          if (details.selected?.metaPath && typeof veraStreamPicker !== "undefined") {
            await Promise.all([
              typeof veraStreamPicker.warmTitleIdentityIfNeeded === "function"
                ? veraStreamPicker.warmTitleIdentityIfNeeded({ state: details, type: details.selected.metaPath.type || "", metaId: details.selected.metaPath.id || "" })
                : null,
              details.selected.metaPath.type === "movie" && typeof veraStreamPicker.warmFilmYearIfNeeded === "function"
                ? veraStreamPicker.warmFilmYearIfNeeded({ state: details, type: "movie", metaId: details.selected.metaPath.id || "" })
                : null,
            ]);
            if (!current()) return;
          }
          this.take(details, this.build(details, origin), options);
          item = find(phoneStreams);
        }
      }
      if (item) { veraLast.playing(phoneStreams, item, manual); return; }
      const player = state?.selected;
      const meta = player && player.metaRequest && player.metaRequest.path;
      const path = player && player.streamRequest && player.streamRequest.path;
      if (path && path.id === videoId && player.stream) {
        const st = { ...player.stream, deepLinks: { player: hash } };
        const hint = watchParty.streamHints(st);
        const d = manual && meta?.type !== "movie"
          ? describeStream(String(st.name || ""), `${st.name || ""}\n${st.description || st.title || ""}`, { filename: hint.filename })
          : null;
        veraLast.track(videoId, meta?.id, meta?.type === "movie", { st, hint, d }, manual);
        return;
      }
      veraLast.pending = null;
      veraLast.prev = null;
    },
  } : null;

  const isGuestInParty = () => !!(typeof watchParty !== "undefined" && watchParty && watchParty.party && watchParty.party.active && typeof watchParty.party.isHost === "function" && !watchParty.party.isHost());
  const veraUpNextOn = () => settings.upNext !== "off" && (typeof viewers === "undefined" || !viewers || typeof viewers.current !== "function" || viewers.current()?.veraAutoplay !== "off");

  // Shared pure predicate: whether a stream-list item ({ torrent, st }) or raw stream (st) can play on
  // a Chromecast — not a torrent, has an http(s) URL, and needs no custom request headers
  // (matching playback/payload.js headers and CastMediaSpec.refusalReason).
  function hasCustomRequestHeaders(entry) {
    const st = entry && typeof entry === "object" && entry.st && typeof entry.st === "object" ? entry.st : entry;
    if (!st || typeof st !== "object") return false;
    const hasNonEmpty = (obj) => {
      if (!obj || typeof obj !== "object" || Array.isArray(obj)) return false;
      for (const [rawKey, rawVal] of Object.entries(obj)) {
        if (!String(rawKey || "").trim()) continue;
        if (rawVal != null && String(rawVal).length > 0) return true;
      }
      return false;
    };
    return hasNonEmpty(st.behaviorHints && st.behaviorHints.proxyHeaders && st.behaviorHints.proxyHeaders.request) ||
      hasNonEmpty(st.headers);
  }

  function isCastableStream(entry) {
    if (!entry || typeof entry !== "object") return false;
    const isItem = !!(entry.st && typeof entry.st === "object");
    const st = isItem ? entry.st : entry;
    const rawUrl = typeof st.url === "string" ? st.url.trim() : "";
    if (!/^https?:\/\//i.test(rawUrl)) return false;
    if ((isItem && entry.torrent) || st.torrent) return false;
    if (hasCustomRequestHeaders(st)) return false;
    return true;
  }

  const veraNextCastOn = (opts) => !!(opts && opts.target === "Cast");
  const veraNextTickCast = (opts) => veraNextCastOn(opts) ||
    (!(opts && opts.target) && typeof window !== "undefined" && window.__dxbiTv && typeof window.__dxbiTv.activeTarget === "function" && window.__dxbiTv.activeTarget() === "Cast");
  const veraNextReqKey = (key, playbackId, castOnly, heard) =>
    `${playbackId ? `${key}|${playbackId}` : key}${castOnly ? "|Cast" : ""}${heard ? `|audio=${encodeURIComponent(heard)}` : ""}`;
  const veraNextHeard = (opts) => typeof opts?.heard === "string" ? opts.heard.trim() : "";
  const veraNextLanguage = (item, heard) => (item.d.langs || []).some((lang) => veraPick.langMatch(lang, heard));
  const veraNextCheckCast = (r) => {
    if (!isCastableStream(r.item)) { veraNext.ready = null; veraNext.started = false; return false; }
    if (Array.isArray(r.spares)) r.spares = r.spares.filter(isCastableStream);
    return true;
  };

  // Vera: the next episode by Vera's rules (section 11's pick) for the apps' own player (the phone's and, from
  // REV 124, the TV's), which reports where it is: ahead of the end (including short shows and validated credits)
  // the next episode's stream is picked the way Play picks, the one playing counting as the last choice; two-phase
  // peek/commit lets closeHandoff verify stillCurrent before touching veraLast/phoneStreams/veraTvList.
  const veraNextApp = typeof __VERA_TARGET__ === "undefined" || __VERA_TARGET__ !== "desktop" ? {
    tick(timeMs, durationMs, playbackId = "", creditsAtSec = 0, nextCardSec = 50, opts = {}) {
      if (typeof veraNext === "undefined" || (!settings.quickPlay && !veraUpNextOn()) || isGuestInParty()) return;
      if (!veraNext.canEncode()) return;
      const parts = (location.hash || "").split("?")[0].split("/");
      const routeType = (() => { try { return decodeURIComponent(parts[5] || ""); } catch (_) { return parts[5] || ""; } })();
      if (currentRoute() !== "player" || parts.length < 8 || !routeType || routeType === "movie") return;
      const dur = durationMs / 1000, t = timeMs / 1000;
      if (!(dur >= 30) || !(t > 0)) return;
      const key = location.hash.split("?")[0];
      const castOnly = veraNextTickCast(opts);
      const reqKey = veraNextReqKey(key, playbackId, castOnly);
      if (veraNext.key !== reqKey) { veraNext.key = reqKey; veraNext.started = false; veraNext.retryAt = 0; veraNext.retries = 0; }
      if (veraNext.ready && Date.now() - veraNext.ready.at > 45 * 60000) {
        veraNext.ready = null;
        veraNext.started = false;
      }
      if (veraNext.retryAt && Date.now() < veraNext.retryAt) return;
      const triggerAt = typeof veraNextTriggerSec === "function"
        ? veraNextTriggerSec(dur, creditsAtSec, nextCardSec)
        : (dur <= 90 ? Math.min(5, dur * 0.15) : Math.max(15, Math.min(Math.max(dur - 420, dur * 0.70), (creditsAtSec > dur * 0.6 && creditsAtSec <= dur - 5 ? creditsAtSec : Infinity) - 150, (nextCardSec > 0 ? dur - Math.min(nextCardSec, dur / 3, 10 + Math.max(0, (dur - 120) / 60) + Math.max(0, (dur - 900) / 8)) : Infinity) - 90)));
      if (veraNext.started || t < triggerAt) return;
      veraNext.start(key, { playbackId, durSec: dur, ...(castOnly ? { target: "Cast" } : {}) });
    },
    peek(playbackId = "", opts = {}) {
      const force = !!(opts && opts.force);
      const r = typeof veraNext === "undefined" ? null : veraNext.ready;
      if (!r || isGuestInParty() || (!force && !settings.quickPlay && !veraUpNextOn()) || Date.now() - r.at > 45 * 60000) return null;
      if (r.viewer != null && veraNext.viewerId() !== r.viewer) return null;
      const from = location.hash.split("?")[0].split("/").map((p) => { try { return decodeURIComponent(p); } catch (_) { return p; } });
      if (from[6] !== r.metaId || from[7] !== r.fromVideoId) return null;
      if (playbackId && r.playbackId && r.playbackId !== playbackId) return null;
      if (veraNextCastOn(opts) && !veraNextCheckCast(r)) return null;
      // (picked for a TV, and the video goes on in the phone's player since: the phone plays more than that)
      if (r.castOnly && !veraNextCastOn(opts)) return null;
      const heard = veraNextHeard(opts);
      if (heard && heard !== r.heard && !veraNextLanguage(r.item, heard)) return null;
      if (veraLast.isFailedRoute(r.videoId, r.hash)) return null;
      return r;
    },
    commit(r) {
      if (typeof veraNext === "undefined" || !r || veraNext.ready !== r || isGuestInParty()) return null;
      if ((r.viewer != null && r.viewer !== veraNext.viewerId()) || veraLast.isFailedRoute(r.videoId, r.hash)) return null;
      veraNext.ready = null;
      if (IN_TV && typeof veraTvList !== "undefined" && veraTvList && r.tvItems) {
        const selected = { streamPath: { id: r.videoId }, metaPath: { id: r.metaId, type: r.type } };
        // (P0-A: with its title, as the phone's below)
        veraTvList.take({ selected, ...(r.meta ? { metaItem: { content: { type: "Ready", content: r.meta } } } : {}) }, r.tvItems, r.options);
      } else if (Array.isArray(r.pool) && r.pool.length) {
        phoneStreams = {
          items: r.pool,
          options: r.options || { limit: veraPick.limit(settings.quickPlayQuality), fallback: settings.quickPlayFallback, torrents: false },
          library: [],
          // (P0-A: the title travels with the pool, so the next episode's Quality list, order and retries check its
          // streams against it rather than an unknown title, which 18+ off blocks)
          state: {
            selected: { streamPath: { id: r.videoId }, metaPath: { id: r.metaId, type: r.type || "series" } },
            ...(r.meta ? { metaItem: { content: { type: "Ready", content: r.meta } } } : {}),
          },
          veraPick: r.item,
          ...(r.castOnly ? { veraCastPick: r.item, casting: true } : {}),
        };
      }
      quickPlay.veraSparesVideoId = r.videoId;
      // (one that failed since the pick was made is no spare)
      quickPlay.spares = r.spares.filter((x) => !veraLast.isFailedRoute(r.videoId, x.st.deepLinks.player)).slice(0, 1);
      veraLast.track(r.videoId, r.metaId, false, r.item, false); // (Vera: section 24)
      if (r.resolvedUrl && r.item && r.item.st && r.item.st.url && Date.now() - r.at < 15 * 60000 && typeof veraLink !== "undefined" && veraLink.rememberResolved) {
        veraLink.rememberResolved(r.item.st.url, r.resolvedUrl);
      }
      quickPlay.announce = quickPlay.label(r.item.d);
      log("next episode: Vera's pick instead of Stremio's");
      return r.hash;
    },
    async peekAsync(timeoutMs = 8000, opts = {}) {
      const playbackId = (opts && opts.playbackId) || "";
      const ready = this.peek(playbackId, opts);
      if (ready) return ready;
      const force = !!(opts && opts.force);
      if (typeof veraNext === "undefined" || (!force && !settings.quickPlay && !veraUpNextOn()) || isGuestInParty() || !veraNext.canEncode()) return null;
      const parts = (location.hash || "").split("?")[0].split("/");
      const routeType = (() => { try { return decodeURIComponent(parts[5] || ""); } catch (_) { return parts[5] || ""; } })();
      if (currentRoute() !== "player" || parts.length < 8 || !routeType || routeType === "movie") return null;
      const ms = Math.max(1000, Math.min(Number(timeoutMs) || 8000, 15000));
      const deadlineAt = Date.now() + ms;
      const promise = veraNext.start(location.hash.split("?")[0], { playbackId, onDemand: true, deadlineAt, heard: veraNextHeard(opts), ...(veraNextCastOn(opts) ? { target: "Cast" } : {}) });
      let timer = null;
      try {
        await Promise.race([promise, new Promise((r) => { timer = setTimeout(r, ms); })]);
      } finally {
        if (timer) clearTimeout(timer);
      }
      return this.peek(playbackId, opts);
    },
    link(opts) {
      const r = this.peek(opts && opts.playbackId, opts);
      return r ? this.commit(r) : null;
    },
    async linkAsync(timeoutMs = 8000, opts = {}) {
      const r = await this.peekAsync(timeoutMs, opts);
      return r ? this.commit(r) : null;
    },
  } : null;

  // Vera: the next episode by Vera's rules (see Vera's patch.mjs, section 11)
  const veraNext = {
    key: null,
    keyAt: 0,
    started: false,
    armed: false,
    retryAt: 0,
    retries: 0,
    inflight: null, // { key, viewer, playbackId, promise, accelerate }
    ready: null, // { metaId, type, fromVideoId, videoId, viewer, playbackId, hash, item, spares, pool, tvItems, options, resolvedUrl, at }

    viewerId() {
      return (typeof viewers !== "undefined" && viewers && typeof viewers.current === "function" && viewers.current() && viewers.current().id) || "";
    },

    on() {
      return (!!settings.quickPlay || veraUpNextOn()) && !IN_TV && !isGuestInParty() && this.canEncode();
    },

    start(key, opts = {}) {
      const playbackId = (opts && opts.playbackId) || "";
      const castOnly = veraNextCastOn(opts);
      const heard = veraNextHeard(opts);
      const reqKey = veraNextReqKey(key, playbackId, castOnly, heard);
      const viewer = this.viewerId();
      if (this.inflight && this.inflight.key === reqKey && this.inflight.viewer === viewer) {
        if (opts && opts.onDemand && typeof this.inflight.accelerate === "function") {
          this.inflight.accelerate(opts.deadlineAt || Date.now() + 8000);
        }
        return this.inflight.promise;
      }
      if (this.key !== reqKey) { this.key = reqKey; this.keyAt = Date.now(); this.armed = false; this.retryAt = 0; this.retries = 0; }
      this.started = true;
      const isRetry = this.retries > 0;
      const accel = {
        onDemand: !!(opts && opts.onDemand),
        deadlineAt: (opts && opts.deadlineAt) || 0,
        listeners: new Set(),
        accelerate(deadlineAt) {
          this.onDemand = true;
          if (deadlineAt > 0) this.deadlineAt = this.deadlineAt > 0 ? Math.min(this.deadlineAt, deadlineAt) : deadlineAt;
          for (const fn of this.listeners) { try { fn(); } catch (_) {} }
        },
        listen(fn) {
          this.listeners.add(fn);
          if (this.onDemand) fn();
          return () => this.listeners.delete(fn);
        },
      };
      const durSec = Number(opts && opts.durSec) || 0;
      const backoffMs = () => Math.min(30000, Math.max(5000, durSec > 0 ? (durSec * 1000) / 4 : 15000));
      const promise = this.prepare(reqKey, viewer, { playbackId, accel, isRetry, heard, ...(castOnly ? { target: "Cast" } : {}) }).then((ok) => {
        if (ok === false && this.key === reqKey && this.retries < 2) {
          this.retries++;
          this.started = false;
          this.retryAt = Date.now() + backoffMs();
        }
        return ok;
      }, (err) => {
        if (this.key === reqKey && this.retries < 2) {
          this.retries++;
          this.started = false;
          this.retryAt = Date.now() + backoffMs();
        }
        log("next episode pick failed", err && err.message);
        return false;
      }).finally(() => { if (this.inflight && this.inflight.promise === promise) this.inflight = null; });
      this.inflight = { key: reqKey, viewer, playbackId, promise, accelerate: (d) => accel.accelerate(d) };
      return promise;
    },

    async prepare(key, viewer = this.viewerId(), opts = {}) {
      const onTv = IN_TV && (typeof __VERA_TARGET__ === "undefined" || __VERA_TARGET__ === "tv");
      const playbackId = (opts && opts.playbackId) || "";
      const castOnly = !!(opts && opts.target === "Cast");
      const heard = veraNextHeard(opts);
      const accel = (opts && opts.accel) || { onDemand: false, deadlineAt: 0, listen: () => () => {} };
      const stillLive = () => !this.gone && this.key === key && this.viewerId() === viewer;
      // (H2: who the next episode's list is for, before anything is awaited)
      const veraOrigin = typeof veraStreamCheckOrigin === "function" ? veraStreamCheckOrigin() : undefined;
      const [ctx, player, server] = await Promise.all([
        core().getState("ctx"),
        core().getState("player").catch(() => null),
        core().getState("streaming_server").catch(() => null),
      ]);
      const sel = player && player.selected;
      const metaBase = sel && sel.metaRequest && sel.metaRequest.base;
      const mp = sel && sel.metaRequest && sel.metaRequest.path;
      const sp = sel && sel.streamRequest && sel.streamRequest.path;
      const nv = player && player.nextVideo;
      if (!stillLive()) return true;
      if (!metaBase || !mp || !sp || !nv || !nv.id) return false;
      const aired = typeof veraOut === "function" ? veraOut(nv) : !nv.upcoming;
      if (!aired) return true;
      const cur = { type: mp.type, metaId: mp.id, videoId: String(sp.id) };
      const next = { id: nv.id };
      // Vera: its Skip intro times too, so the player has them at once (vera/patch.mjs section 18)
      // (on mobile, PhonePlayer fetches skips natively via VeraSkipClient)
      if (settings.skipButtons && !skip.cache.has(next.id) && !(typeof __VERA_TARGET__ !== "undefined" && __VERA_TARGET__ === "mobile")) {
        skip.veraFetch({ type: cur.type, metaId: cur.metaId, videoId: next.id }).then((got) => { if (got.keep) skip.cache.set(next.id, got.segs); }, () => {});
      }
      const serverUp = !!(server && server.settings && server.settings.type === "Ready");
      const veraMetaObj = player && player.metaItem && player.metaItem.type === "Ready" ? player.metaItem.content : null;
      if (typeof veraStreamPicker !== "undefined" && typeof veraStreamPicker.warmTitleIdentityIfNeeded === "function") {
        await veraStreamPicker.warmTitleIdentityIfNeeded({ meta: veraMetaObj, type: cur.type, metaId: cur.metaId });
      }
      const options = {
        limit: veraPick.limit(settings.quickPlayQuality),
        fallback: settings.quickPlayFallback,
        torrents: serverUp || (IN_TV && settings.tvTorrents),
        desiredLangs: typeof veraDesiredLangs === "function" ? veraDesiredLangs(ctx && ctx.profile, veraMetaObj) : undefined,
      };
      if (castOnly) options.torrents = false;
      const now = sel.stream || null;
      const h = watchParty.streamHints(now);
      const nextBaseState = { metaItem: { content: player.metaItem } };
      const normalize = (raw, warm = false) => veraStreamPicker.prepareStreams({
        rawEntries: raw, state: nextBaseState, meta: veraMetaObj, video: nextVid || nv,
        type: cur.type, videoId: next.id, metaId: cur.metaId, origin: veraOrigin,
        keepHidden: true, onlyThisEpisode: true,
        postFilter: (list) => list.filter((x) => !veraSameFile(x, now, h)),
        warm,
      });
      const isEligible = (x) => isUsableStream(x, options.torrents) && (!castOnly || isCastableStream(x));
      // Vera (P4-3): match Core's contentSettings (Streams hidden/position) and meta_streams shadowing
      const streamContentSetting = (transportUrl) => {
        const cs = ctx && ctx.contentSettings;
        if (!cs || !transportUrl) return { hidden: false, position: 0 };
        const k = `Streams|${transportUrl}`;
        const items = cs.items !== undefined ? cs.items : cs;
        let entry = null;
        if (Array.isArray(items)) {
          entry = items.find((x) => x && (x.key === k || (x.group === "Streams" && (x.transportUrl === transportUrl || x.addon === transportUrl)))) || null;
        } else if (items && typeof items === "object") {
          entry = items[k] || null;
        }
        const pos = entry && typeof entry.position === "number" && Number.isFinite(entry.position) ? entry.position : 0;
        return { hidden: !!(entry && entry.hidden), position: pos };
      };
      const buildStreamUrl = (a) => {
        if (typeof metadataSource !== "undefined" && metadataSource && typeof metadataSource.url === "function") {
          return metadataSource.url(a, "stream", cur.type, next.id);
        }
        const raw = String((a && a.transportUrl) || "");
        if (!/^https?:\/\//i.test(raw)) return null;
        const qIdx = raw.indexOf("?");
        const hashIdx = raw.indexOf("#");
        const end = hashIdx >= 0 ? (qIdx >= 0 ? Math.min(qIdx, hashIdx) : hashIdx) : qIdx;
        const query = qIdx >= 0 ? raw.slice(qIdx, hashIdx >= 0 && hashIdx > qIdx ? hashIdx : undefined) : "";
        const path = (end >= 0 ? raw.slice(0, end) : raw).replace(/\/+$/, "");
        if (/\/stremio\/v1$/i.test(path)) return null;
        const base = path.replace(/\/manifest\.json$/i, "");
        return `${base}/stream/${encodeURIComponent(cur.type)}/${encodeURIComponent(next.id)}.json${query}`;
      };
      const allAddons = (ctx && ctx.profile && ctx.profile.addons) || [];
      const allowedSource = (a) => !veraAdultTitleMarked(a?.manifest) || (veraAdultTitleMarked(veraMetaObj) && veraAdultOptIn());
      const nextVid = (veraMetaObj && Array.isArray(veraMetaObj.videos) ? veraMetaObj.videos.find((v) => v && v.id === next.id) : null) || nv;
      const embeddedStreams = Array.isArray(nextVid && nextVid.streams) && nextVid.streams.length
        ? nextVid.streams
        : (Array.isArray(nv && nv.streams) && nv.streams.length ? nv.streams : null);
      const isYtNext = String(next.id || "").startsWith("yt_id:");
      const hasEmbedded = !!(embeddedStreams || isYtNext);
      let fetched = [];
      let anyAddonFailed = false;
      if (hasEmbedded) {
        if (streamContentSetting(metaBase).hidden) return true;
        if (!embeddedStreams) return true;
        const metaAddon = allAddons.find((a) => a && a.transportUrl === metaBase) || { transportUrl: metaBase, manifest: { name: "" } };
        if (!allowedSource(metaAddon)) return true;
        fetched = embeddedStreams.map((st) => ({ st, addon: metaAddon }));
      } else {
        const addonReqs = allAddons
          .filter((a) => allowedSource(a) && addonServes(a.manifest, "stream", cur.type, next.id) && !streamContentSetting(a.transportUrl).hidden)
          .sort((a, b) => streamContentSetting(a.transportUrl).position - streamContentSetting(b.transportUrl).position)
          .map((a) => ({ a, streamUrl: buildStreamUrl(a) }))
          .filter((x) => !!x.streamUrl);
        const buckets = addonReqs.map(() => []);
        const orderedRaw = () => buckets.flat();
        let firstUsableAt = 0;
        fetched = addonReqs.length ? await new Promise((resolve) => {
          let pending = addonReqs.length;
          let settled = false;
          let settleTimer = null;
          let deadlineTimer = null;
          let unlisten = () => {};
          const done = () => {
            if (settled) return;
            if (pending > 0) anyAddonFailed = true;
            settled = true;
            unlisten();
            if (settleTimer) { clearTimeout(settleTimer); settleTimer = null; }
            if (deadlineTimer) { clearTimeout(deadlineTimer); deadlineTimer = null; }
            resolve(orderedRaw());
          };
          const scheduleSettle = () => {
            if (settled || !accel.onDemand) return;
            if (accel.deadlineAt > 0 && typeof setTimeout === "function") {
              if (deadlineTimer) clearTimeout(deadlineTimer);
              deadlineTimer = setTimeout(done, Math.max(0, accel.deadlineAt - Date.now() - 800));
            }
            if (!firstUsableAt) return;
            const wait = Math.max(0, 1500 - (Date.now() - firstUsableAt));
            if (wait === 0) { done(); return; }
            if (!settleTimer && typeof setTimeout === "function") settleTimer = setTimeout(done, wait);
          };
          unlisten = accel.listen(scheduleSettle);
          addonReqs.forEach(({ a, streamUrl }, idx) => {
            fetch(streamUrl, { signal: AbortSignal.timeout(12000) })
              .then((r) => {
                if (!r.ok) { anyAddonFailed = true; return null; }
                return r.json();
              })
              .then((j) => {
                if (settled || !stillLive()) return;
                const arr = (j && Array.isArray(j.streams) ? j.streams : []).map((st) => ({ st, addon: a, addonKey: (a && a.transportUrl) || `addon:${idx}` }));
                if (arr.length) {
                  buckets[idx] = arr;
                  if (!firstUsableAt && normalize(orderedRaw()).some(isEligible)) {
                    firstUsableAt = Date.now();
                    scheduleSettle();
                  }
                }
              })
              .catch(() => { anyAddonFailed = true; })
              .finally(() => { if (--pending <= 0) done(); });
          });
        }) : [];
      }
      if (!stillLive()) return true;
      const link = async (it) => {
        const encoded = await this.encodeStream(it.st);
        if (typeof encoded !== "string" || !encoded) throw new Error("no stream link");
        return `#/player/${encodeURIComponent(encoded)}/${encodeURIComponent(it.transportUrl)}/${encodeURIComponent(metaBase)}/${encodeURIComponent(cur.type)}/${encodeURIComponent(cur.metaId)}/${encodeURIComponent(next.id)}`;
      };
      const withLink = async (it) => ({ ...it, st: { ...it.st, deepLinks: { player: await link(it) } } });
      const linked = new Map();
      let eligible = normalize(fetched, true).filter((x) => isEligible(x) && !x.d?.offTitle);
      // Encoding the entire list is only needed when this episode has a failed route to compare with.
      if (eligible.length && (veraLast.failedRouteOf(next.id, viewer) || veraLast.hasTransientRoute(next.id, viewer))) {
        const results = await Promise.allSettled(eligible.map(withLink));
        if (!stillLive()) return true;
        const failed = veraLast.failedNow(next.id, viewer);
        eligible = eligible.filter((raw, i) => {
          const result = results[i];
          if (result.status !== "fulfilled") return false;
          if (failed(result.value.st.deepLinks.player)) return false;
          linked.set(raw, result.value);
          return true;
        });
      }
      const encode = (it) => linked.get(it) || withLink(it);
      if (hasEmbedded && !eligible.length) return true;
      // the stream playing now is the viewer's last choice (its file name is this episode's own, so it
      // isn't compared as a name: vera/picker/core.js compares its release group, given as "release")
      const curVid = veraMetaObj && Array.isArray(veraMetaObj.videos) ? veraMetaObj.videos.find((v) => v.id === cur.videoId) : null;
      const curRt = typeof veraRuntimeSec === "function" ? veraRuntimeSec(veraMetaObj, curVid, cur.type) : {};
      // (a lighter stream the slow start asked for isn't their choice: the one they had is. SlowStartSpec.lean, section 6)
      const lent = now && typeof veraLast !== "undefined" && veraLast.lentFrom ? veraLast.lentFrom(cur.videoId) : null;
      const like = lent ? lent.item.st : now;
      const lh = lent ? watchParty.streamHints(like) : h;
      const dn = like
        ? describeStream(
            String(like.name || ""),
            `${like.name || ""}\n${like.description || like.title || ""}${lh.filename ? `\n${lh.filename}` : ""}`,
            { filename: lh.filename, ...curRt },
          )
        : null;
      const memory = like
        ? {
            infoHash: lh.infoHash,
            filename: null,
            release: lh.filename,
            bingeGroup: lh.bingeGroup,
            ...(dn.res > 0 ? { res: dn.res } : {}),
            ...(dn.provider && dn.provider !== "Unknown" ? { provider: dn.provider } : {}),
            langs: heard ? [heard] : dn.langs,
          }
        : heard ? { ...quickPlay.memory(cur.metaId), langs: [heard] } : quickPlay.memory(cur.metaId);
      // (the quality the viewer tapped for this title on the TV, while that's what plays: castNextQuality in PickerSpec.lean)
      const veraAsked = quickPlay.veraCastQuality;
      if (veraAsked && castOnly && dn && veraAsked.metaId === cur.metaId && veraAsked.res === dn.res) Object.assign(options, { limit: veraAsked.res, _target: veraAsked.res });
      else if (veraAsked) quickPlay.veraCastQuality = null;
      const forTarget = (fn) => (castOnly && typeof veraPick.withCasting === "function" ? veraPick.withCasting(true, fn) : fn());
      const choice = eligible.length ? forTarget(() => veraPick.choose(eligible, memory, { ...options, fallback: "best" })) : null;
      // (where the page itself plays the video: an app's own player never reads the page's cache, so a start fetched into
      // it there is a megabyte for nothing)
      const pagePlays = !IN_TV && (typeof __VERA_TARGET__ === "undefined" || __VERA_TARGET__ === "desktop");
      if (!choice) {
        // nothing Vera would start by itself: Stremio's own choice, warmed once (never repeated on retry or embedded shadowing)
        if (pagePlays && !castOnly && !hasEmbedded && !opts.isRetry && settings.preloadNext && typeof prefetch !== "undefined" && prefetch.run) prefetch.run({ ...cur, hints: h }, next).catch(() => { /* as dx.bi */ });
        return !anyAddonFailed;
      }
      const dedupeKeyOf = (x) => veraPick.dedupeKey(x) || (x && x.hint && x.hint.infoHash ? "ih:" + x.hint.infoHash : null);
      // (its link must answer with the file, else the next safe one from up to 6 deduplicated eligible candidates)
      const candidates = forTarget(() => veraStreamPicker.buildProbeCandidates(eligible, choice.item, options, { max: 6 }));
      const orderedEligible = forTarget(() => veraPick.order(eligible, options));
      const bad = new Set();
      const probeBudgetMs = accel.onDemand && accel.deadlineAt > 0
        ? Math.max(800, accel.deadlineAt - Date.now() - 800)
        : 12000;
      const probeInfo = {};
      const good = await veraStreamPicker.probeFirst(candidates, { bad, live: stillLive, budgetMs: probeBudgetMs, accel, info: probeInfo });
      if (!stillLive()) return true;
      if (!good) {
        if (pagePlays && !castOnly && !hasEmbedded && !opts.isRetry && settings.preloadNext && typeof prefetch !== "undefined" && prefetch.run) prefetch.run({ ...cur, hints: h }, next).catch(() => { /* as dx.bi */ });
        // (REV 132: a passing outage, HTTP 429/5xx or no answer, is tried again like a failed addon)
        return !(anyAddonFailed || probeInfo.transient);
      }
      // Encode winner FIRST so an unencodable spare/pool item can never discard the winner
      const item = await encode(good);
      const spares = [];
      const rawSpares = forTarget(() => veraPick.spares(eligible.filter((x) => !bad.has(x)), good, options));
      for (const x of rawSpares) {
        try { spares.push(await encode(x)); } catch (_) { /* skip unencodable */ }
      }
      // One playable pick per resolution tier [out] lacks, for Episode 2's Quality menu (until [more]() is false)
      const addTiers = async (out, seenRaw, more = () => true) => {
        const haveRes = new Set(out.map((x) => x.d && x.d.res).filter((r) => r > 0));
        const usable = eligible.filter((x) => !bad.has(x));
        const tiers = [...new Set(usable.map((x) => x.d && x.d.res).filter((r) => r > 0 && !haveRes.has(r)))].sort((a, b) => b - a);
        for (const r of tiers) {
          if (!more()) break;
          const pick = forTarget(() => (veraPick.choose(usable.filter((x) => x.d && x.d.res === r), null, { torrents: options.torrents, desiredLangs: options.desiredLangs, fallback: "best" }) || {}).item);
          if (pick && !seenRaw.has(pick) && forTarget(() => veraPick.playable(pick.d))) {
            seenRaw.add(pick);
            try { out.push(await encode(pick)); } catch (_) { /* skip unencodable */ }
          }
        }
        return out;
      };
      const addMirrors = async (out, seenRaw) => {
        if (!window.__dxbiTv?.sameFileMirrors) return out; // (Android's native screens: vera/bridge/playback.js)
        const mirrors = forTarget(() => veraPick.mirrors(eligible.filter((x) => !bad.has(x)), good, { ...options, torrents: false, casting: castOnly, isCastable: isCastableStream, max: 2 }));
        for (const x of mirrors) {
          if (seenRaw.has(x)) continue;
          seenRaw.add(x);
          try { out.push(await encode(x)); } catch (_) { /* skip unencodable */ }
        }
        return out;
      };
      const buildPool = async (cap) => {
        const out = [item, ...spares];
        const seenRaw = new Set([good, ...rawSpares]);
        const seenKeys = new Set();
        const addKey = (x) => {
          const dk = dedupeKeyOf(x);
          if (dk && seenKeys.has(dk)) return false;
          if (dk) seenKeys.add(dk);
          return true;
        };
        addKey(good);
        for (const x of rawSpares) addKey(x);
        for (const x of orderedEligible) {
          if (out.length >= cap) break;
          if (seenRaw.has(x) || bad.has(x) || !addKey(x)) continue;
          seenRaw.add(x);
          try { out.push(await encode(x)); } catch (_) { /* skip unencodable */ }
        }
        // Ensure every distinct resolution tier has a playable pick for Episode 2's Quality menu
        await addTiers(out, seenRaw);
        // Reserve up to 2 same-file mirror slots outside the cap so Play Next doesn't drop them
        return addMirrors(out, seenRaw);
      };
      if (!stillLive()) return true;
      const resolvedUrl = typeof veraLink !== "undefined" && veraLink.resolved && good.st && good.st.url ? veraLink.resolved(good.st.url) : "";
      const readyObj = { metaId: cur.metaId, type: cur.type, meta: veraMetaObj, fromVideoId: cur.videoId, videoId: next.id, viewer, playbackId, hash: item.st.deepLinks.player, item, spares, pool: onTv ? undefined : [item, ...spares], tvItems: onTv ? [item, ...spares] : undefined, options, resolvedUrl, castOnly, heard, at: Date.now() };
      if (accel.onDemand) {
        // (REV 132) Asked for now: no full 16-24 encode pool, but one pick per missing resolution tier while the
        // deadline allows, in the published pool itself so Episode 2's Quality menu keeps every tier.
        const quickSeen = new Set([good, ...rawSpares]);
        const quick = await addTiers([item, ...spares], quickSeen,
          () => !(accel.deadlineAt > 0) || accel.deadlineAt - Date.now() > 600);
        await addMirrors(quick, quickSeen);
        if (!stillLive()) return true;
        if (onTv) readyObj.tvItems = quick;
        else readyObj.pool = quick;
        this.ready = readyObj;
      } else {
        const full = await buildPool(onTv ? 24 : 16);
        if (!stillLive()) return true;
        if (onTv) readyObj.tvItems = full;
        else readyObj.pool = full;
        this.ready = readyObj;
      }
      log("next episode picked:", quickPlay.label(item.d));
      // The viewer may have opted out while the links were being prepared or while the server found peers.
      const mayWarm = () => stillLive() && settings.preloadNext &&
        veraStreamAdultVerdict(item.st, veraMetaObj, { videoId: next.id }) === "allow" &&
        (!resolvedUrl || veraStreamAdultVerdict({ url: resolvedUrl }, veraMetaObj, { videoId: next.id }) === "allow");
      if (!mayWarm()) return true;
      // warm it (a cached debrid link only, so nothing new is added to the account)
      if (pagePlays && item.d.instant && !item.torrent && /^https?:/.test(String(item.st.url))) {
        prefetch.warm(item.st.url, 1 << 20).catch(() => { /* it plays all the same */ });
      } else if (item.torrent && serverUp && /^[0-9a-f]{40}$/i.test(item.st.infoHash)) {
        // a torrent: the streaming server finds peers and fetches the start of the file
        const serverUrl = streamingServerUrl();
        const ih = String(item.st.infoHash).toLowerCase();
        const sources = [`dht:${ih}`].concat(Array.isArray(item.st.sources) ? item.st.sources : []);
        fetch(`${serverUrl}/${ih}/create`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ torrent: { infoHash: ih }, peerSearch: { sources, min: 40, max: 150 } }),
          signal: AbortSignal.timeout(120000),
        }).then((r) => (r.ok && Number.isInteger(item.st.fileIdx) && mayWarm() ? prefetch.warm(`${serverUrl}/${ih}/${item.st.fileIdx}`, 8 << 20) : null)).catch(() => { /* it plays all the same */ });
      }
      return true;
    },

    linkAsync(timeoutMs = 8000, opts = {}) {
      return veraNextApp ? veraNextApp.linkAsync(timeoutMs, opts) : Promise.resolve(null);
    },

    canEncode() {
      return !!(
        (window.core && typeof window.core.encodeStream === "function") ||
        (window.services && window.services.core && window.services.core.transport && typeof window.services.core.transport.encodeStream === "function") ||
        (typeof downloads !== "undefined" && typeof downloads.encode === "function" && typeof CompressionStream === "function" && typeof Blob === "function")
      );
    },

    async encodeStream(st) {
      const fn = (window.core && typeof window.core.encodeStream === "function" && window.core.encodeStream.bind(window.core)) ||
        (window.services && window.services.core && window.services.core.transport && typeof window.services.core.transport.encodeStream === "function" && window.services.core.transport.encodeStream.bind(window.services.core.transport));
      if (fn) {
        try {
          const out = await fn(st);
          if (typeof out === "string" && out) return out;
        } catch (_) { /* fall back to JS deflate encoder */ }
      }
      if (typeof downloads !== "undefined" && typeof downloads.encode === "function" && typeof CompressionStream === "function" && typeof Blob === "function") {
        return downloads.encode(st);
      }
      throw new Error("no stream encoder");
    },

    ...(typeof __VERA_TARGET__ === "undefined" || __VERA_TARGET__ === "desktop" ? {
    // Ahead of the end (including short shows and validated credits), on its own timer, whether dx.bi's countdown is on or off
    tick() {
      if (!this.on() || currentRoute() !== "player" || !isSeriesRoute()) return;
      const v = document.querySelector('[class*="player-container"] video');
      if (!v || !isFinite(v.duration) || v.duration < 30) return;
      const key = location.hash.split("?")[0];
      if (this.key !== key) { this.key = key; this.keyAt = Date.now(); this.started = false; this.armed = false; this.retryAt = 0; this.retries = 0; }
      if (this.ready && Date.now() - this.ready.at > 45 * 60000) { this.ready = null; this.started = false; }
      if (this.retryAt && Date.now() < this.retryAt) return;
      const credits = typeof skip !== "undefined" && Array.isArray(skip.segments) ? skip.segments.find((s) => s && s.type === "credits") : null;
      const creditsAtSec = credits && credits.start > 0 ? credits.start : 0;
      // (the computer keeps Stremio's own 35 s popup window: Vera's 50 s card setting is the apps')
      const at = typeof veraNextTriggerSec === "function"
        ? veraNextTriggerSec(v.duration, creditsAtSec, 35)
        : (v.duration <= 90 ? Math.min(5, v.duration * 0.15) : Math.max(v.duration - 420, v.duration * 0.70));
      // (right after a switch the player still reports the last episode's time for a moment)
      if (!this.armed) {
        if (v.currentTime < at || Date.now() - this.keyAt > 8000) this.armed = true;
        else return;
      }
      if (this.started || v.currentTime < at) return;
      if (upNext.next && upNext.next.skipped) return; // (dx.bi's filler skip opens a later episode itself)
      // (the player not knowing the next episode yet: tried again on a later tick)
      this.start(key, { durSec: v.duration });
    },
    // Stremio moving the player on to the next episode (an address it puts in place of the
    // player's): Vera's pick for that episode, or null to leave it
    swap(url) {
      const r = this.ready;
      if (!r || !this.on() || currentRoute() !== "player") return null;
      if (Date.now() - r.at > 45 * 60000 || (r.viewer != null && this.viewerId() !== r.viewer)) { this.ready = null; return null; }
      // only when moving on from the episode it was picked on (not a later Change, spare or visit)
      const from = location.hash.split("?")[0].split("/").map((p) => { try { return decodeURIComponent(p); } catch (_) { return p; } });
      if (from[6] !== r.metaId || from[7] !== r.fromVideoId) return null;
      const at = url.indexOf("#");
      if (at < 0) return null;
      const hash = url.slice(at);
      if (hash === r.hash) return null;
      const parts = hash.split("?")[0].split("/").map((p) => { try { return decodeURIComponent(p); } catch (_) { return p; } });
      const target = parts[1] === "player" ? { id: parts[6], videoId: parts[7] } : parts[1] === "detail" ? { id: parts[3], videoId: parts[4] } : null;
      if (!target || target.id !== r.metaId || target.videoId !== r.videoId) return null;
      this.ready = null;
      quickPlay.from = `#/detail/series/${encodeURIComponent(r.metaId)}/${encodeURIComponent(r.videoId)}`;
      quickPlay.spares = r.spares;
      quickPlay.announce = quickPlay.label(r.item.d);
      quickPlay.veraTrack(r.item);
      // (watched once the next episode's own video is in: the player keeps the element)
      clearInterval(quickPlay.watching);
      clearTimeout(this.watchTimer);
      this.watchTimer = setTimeout(() => { if (!this.gone && currentRoute() === "player" && location.hash.split("?")[0] === r.hash.split("?")[0]) quickPlay.watch(); }, 3000);
      log("next episode: Vera's pick instead of Stremio's");
      return url.slice(0, at) + r.hash;
    },

    install() {
      this.timer = setInterval(() => this.tick(), 2000);
      const replace = history.replaceState;
      const self = this;
      this.replace = replace;
      this.wrapper = function (state, title, url) {
        let swapped = null;
        if (!self.gone) try { swapped = url != null ? self.swap(String(url)) : null; } catch (_) { swapped = null; }
        return replace.call(this, state, title, swapped || url);
      };
      history.replaceState = this.wrapper;
    },

    // dx.bi loading again (an update, or turned off and on) stops this copy: no second pick, no second swap
    uninstall() {
      this.gone = true;
      this.ready = null;
      this.inflight = null;
      clearInterval(this.timer);
      clearTimeout(this.watchTimer);
      clearInterval(quickPlay.watching); // (the stream watch the swap started)
      if (history.replaceState === this.wrapper) history.replaceState = this.replace;
    },
    } : {}),
  };
  if (typeof __VERA_TARGET__ === "undefined" || __VERA_TARGET__ === "desktop") veraNext.install();
