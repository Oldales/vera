    ...(typeof __VERA_TARGET__ === "undefined" || __VERA_TARGET__ !== "desktop" ? { // (phone and TV: dxbi-tv.js calls these)
    veraResolvedUrl(url) {
      return typeof veraLink !== "undefined" && veraLink.resolved ? veraLink.resolved(url) : "";
    },
    veraStreamMime(url) {
      return typeof veraLink !== "undefined" && veraLink.mime ? veraLink.mime(url) : "";
    },
    veraCachedLanguage(id, type) {
      return typeof veraSearch !== "undefined" && veraSearch.cachedLanguage ? veraSearch.cachedLanguage(id, type) : undefined;
    },
    } : {}),
    // (Vera, REV 131: { async: true } from a caller that doesn't hold the player up waiting, so AniSkip's times aren't
    // cut off at 3 s; nothing found because no source answered isn't kept)
    async skipSegments(type, metaId, videoId, opts) {
      if (!settings.skipButtons) return [];
      const key = String(videoId);
      if (skip.cache.has(key)) return skip.cache.get(key);
      const got = await skip.veraFetch({ type, metaId, videoId: key }, opts);
      if (got.keep) skip.cache.set(key, got.segs);
      return got.segs;
    },
    // dx.bi TV's Back button: closes an open hover card, keeping its title selected (true if one was open)
    ...(typeof __VERA_TARGET__ === "undefined" || __VERA_TARGET__ !== "mobile" ? {
      openTrailer: (info) => theatre.open(info),
    } : {}),
    partyInfo() {
      const p = watchParty.party;
      if (!p || !p.active) return null;
      return { code: watchParty.prettyCode(p.code), people: [...p.peers.values()].map((x) => x.name).filter(Boolean), host: !!p.isHost() };
    },
    partyLeave: () => watchParty.party.leave(),
    // (REV 145) dxbi-tv.js: the page closing a party guest's or host's player, for the problem log ("closedPlayer")
    veraPartyNote: (code, details) => watchParty.note(code, details),
    closeParty: () => watchParty.closePanel(),
    findStream: (media, stillWanted, opts) => watchParty.findStream(media, stillWanted, opts),
    quickPlayNext: () => quickPlay.next(),
    // Vera: the watch diary's input (vera/stats/recorder.js)
    diaryStart: (session) => veraStats.diaryStart(session),
    diaryProgress: (tick) => veraStats.diaryProgress(tick),
    diaryClose: (end) => veraStats.diaryClose(end),
    // Vera: who's watching, for an external player on Windows (so outside the phone's and TV's own part below). It outlasts
    // a switch: turn counts the switches made here, profile and was tell a viewer whose id a sync replaced from another one
    veraWatching: () => { const v = viewers.current(); return { id: v.id, profile: v.stremioId || "", turn: viewers.veraTurn || 0, was: viewers.veraWas || {} }; },
    ...(typeof __VERA_TARGET__ === "undefined" || __VERA_TARGET__ !== "desktop" ? { // (phone and TV: dxbi-tv.js calls these)
    // Vera: how the phone's player closed (dxbi-tv.js): kept for next time, or forgotten (section 24)
    veraPlayed: (played, failed, opts) => { try { stats.flush(); } catch (_) { /* no stats here */ } return veraLast.closed(!!played, !!failed, opts); }, // (and the stats it counted go to the profile's other devices now: section 17b)
    // Vera: direct resume launched a player link without phone.play (dxbi-tv.js): bind to playbackId + viewer so close refreshes veraLast
    veraResumeGeneration: () => veraLast.accountGen,
    // (M6) The signed-in account's id, which a direct resume carries through a page restart ("" when signed out)
    veraResumeAccount: () => { try { return typeof cloudSync !== "undefined" && cloudSync ? String((cloudSync.auth() || {}).id || "") : ""; } catch (_) { return ""; } },
    veraResumePlaying: (videoId, link, opts) => veraLast.trackResume(videoId, link, opts),
    veraResumeRouteFailed: (videoId, link, viewer) => veraLast.invalidateRoute(videoId, link, viewer),
    // Vera (L11): a route a slow streaming server hadn't ready yet: passed over for a few minutes, in memory only
    veraResumeRouteBrief: (videoId, link, viewer) => veraLast.recordTransientRoute(videoId, link, viewer),
    // Vera: the stream the phone's player went on to after one that couldn't play (dxbi-tv.js, REV 60): kept once it plays, as a spare is
    veraRetried: (link) => { const item = phoneStreams && phoneStreams.items.find((x) => veraLast.key(x.st.deepLinks.player) === veraLast.key(link)); if (item) veraLast.again(item); },
    // Vera (REV 124): the TV's player is opening [link] for [videoId] (dxbi-tv.js): which stream it is, kept for next
    // time once it plays (the phone's title page says so itself, phone.play)
    veraTvPlaying: (videoId, link, playback) => veraTvList?.playing(videoId, link, playback),
    // Vera (REV 124): Vera's next-episode pick for the TV's player as for the phone's (veraNextApp)
    veraNextTick: (timeMs, durationMs, playbackId, creditsAtSec, nextCardSec, opts) => veraNextApp.tick(timeMs, durationMs, playbackId, creditsAtSec, nextCardSec, opts),
    veraNextPeek: (playbackId, opts) => veraNextApp.peek(playbackId, opts),
    veraNextPeekAsync: (timeoutMs, opts) => veraNextApp.peekAsync(timeoutMs, opts),
    veraNextCommit: (r) => veraNextApp.commit(r),
    veraNextLink: (opts) => veraNextApp.link(opts),
    veraNextLinkAsync: (timeoutMs, opts) => veraNextApp.linkAsync(timeoutMs, opts),
    // Vera (REV 124): Stremio's own skip intro and credits (profiles.js, skipGaps) for the TV's player, which
    // has no hash of the video to give: the core had them within 5 s of Play without one (seen on the phone)
    veraTvSkipGaps: (route, videoId) => (settings.skipButtons && typeof veraStremio !== "undefined" ? veraStremio.skipGaps("", 0, "", route, videoId) : { none: true }),
    // Vera: the same, but the next spare whose link answers with the file (the TV's and phone's
    // player, through dxbi-tv.js); its label, or "" when none is left
    // Vera: the next episode countdown for this profile ("off" when its autoplay is off; section 20)
    veraUpNext: () => (viewers.current().veraAutoplay === "off" ? "off" : settings.upNext),
    // Vera: who's watching (the phone player remembers its choices per profile)
    veraViewer: () => viewers.current().id,
    // Vera: the Stremio profile that viewer is ("": Stremio's profiles off, or a viewer of Vera's own)
    veraViewerProfile: () => (typeof veraStremio !== "undefined" && veraStremio.on() ? viewers.current().stremioId || "" : ""),
    // Vera: records when coreHub.resumeSync dispatched SyncLibraryWithAPI so an empty library stays in loading state
    veraNoteLibrarySync: (id, at) => {
      if (typeof veraSearch === "undefined") return;
      const cur = typeof viewers !== "undefined" && viewers.current ? viewers.current() : null;
      veraSearch.librarySyncAsked = { id: cur ? cur.stremioId : (id || undefined), at: Number(at) || Date.now() };
    },
    ...(typeof __VERA_TARGET__ === "undefined" || __VERA_TARGET__ !== "desktop" ? {
      veraTv2Finding: (on, opts) => {
        if ((typeof __VERA_TARGET__ === "undefined" || __VERA_TARGET__ === "tv") && typeof VERA_TV2 !== "undefined" && VERA_TV2) {
          if (on) return !!VERA_TV2.showFinding?.(opts);
          VERA_TV2.hideFinding?.();
          return true;
        }
        return false;
      },
    } : {}),
    ...(typeof __VERA_TARGET__ === "undefined" || __VERA_TARGET__ === "tv" ? {
      veraTv2Back: () => (typeof VERA_TV2 !== "undefined" && VERA_TV2 && typeof VERA_TV2.handleBack === "function" ? VERA_TV2.handleBack() : false),
      veraTv2HasModal: () => (typeof VERA_TV2 !== "undefined" && VERA_TV2 && typeof VERA_TV2.hasModal === "function" ? VERA_TV2.hasModal() : false),
    } : {}),
    veraQuickPlayNext: async (videoId, expectedHash, { current: stillWanted, replaceWith, target } = {}) => {
      const castOnly = target === "Cast";
      const castOk = (x) => (typeof isCastableStream === "function" ? isCastableStream(x) : false);
      // Android phone WebView also includes `dxbi-tv` in UA; scope strict videoId guard to TV only
      const isTvOnly = IN_TV && (typeof window === "undefined" || !window.__dxbiEngine) && (typeof __VERA_TARGET__ === "undefined" || __VERA_TARGET__ === "tv");
      if ((isTvOnly || replaceWith) && (!videoId || quickPlay.veraSparesVideoId !== videoId)) return "";
      if (isTvOnly && expectedHash && location.hash !== expectedHash) return "";
      if (castOnly && quickPlay.spares.length) {
        quickPlay.spares = quickPlay.spares.filter(castOk);
      }
      if (typeof veraLink !== "undefined" && quickPlay.spares.length) {
        // (those spares only: another Play meanwhile replaces them, and then this one is over)
        const list = quickPlay.spares;
        const from = expectedHash || location.hash;
        const current = () => quickPlay.spares === list && (!isTvOnly || location.hash === from) && (!stillWanted || stillWanted());
        const good = await veraLink.first(list.slice(), new Set(), current, 12000);
        if (!current()) return "";
        quickPlay.spares = good ? list.slice(list.indexOf(good)) : [];
      }
      // (P0-A #12, AdultSafetySpec nextPick: a spare goes on only if it passes the viewer's setting now against its
      // title now, as Quality's stand-ins do. 18+ turned off mid-playback, or a title not known with 18+ off, leaves
      // no spare to go on to. The title: the stream list's, else the player's, else looked up)
      if (quickPlay.spares.length) {
        const list = quickPlay.spares;
        const first = list[0] && list[0].st && list[0].st.deepLinks ? list[0].st.deepLinks.player : "";
        const route = veraPlayerLinkRoute(first);
        const ofTitle = (m) => (m && typeof m === "object" && (!route || !route.metaId || !m.id || m.id === route.metaId) ? m : null);
        let meta = ofTitle(phoneStreams ? veraReadyMeta(phoneStreams.state) : null);
        if (!meta && typeof core === "function") {
          const ps = await Promise.resolve().then(() => core().getState("player")).catch(() => null);
          meta = ofTitle(ps && ps.metaItem && ps.metaItem.type === "Ready" ? ps.metaItem.content : null);
        }
        if (!meta && route && route.metaId && list.some((x) => veraItemAdultVerdict(x, null, { videoId: route && route.videoId }) !== "allow")) {
          meta = ofTitle(await Promise.resolve().then(() => veraAdultTitleLookup(route.type, route.metaId)).catch(() => null));
        }
        if (quickPlay.spares !== list || (isTvOnly && expectedHash && location.hash !== expectedHash) || (stillWanted && !stillWanted())) return "";
        quickPlay.spares = list.filter((x) => veraItemAdultVerdict(x, meta, { videoId: route && route.videoId }) === "allow");
      }
      const veraNextItem = quickPlay.spares[0];
      const veraLabel = quickPlay.next(replaceWith);
      if (veraLabel && veraNextItem) veraLast.again(veraNextItem); // (Vera: section 24)
      return veraLabel;
    },
    veraStreamChoices: (videoId, playing) => {
      const ps = phoneStreams;
      const sel = ps && ps.state && ps.state.selected;
      if (!ps || !videoId || !sel || !sel.streamPath || sel.streamPath.id !== videoId) return [];
      const hash = (link) => (String(link).startsWith("#") ? String(link) : `#${link}`);
      const key = (link) => String(link || "").split("?")[0];
      const torrents = !!ps.options.torrents;
      // (P0-A #12: only streams the viewer may play now; the 18+ switch may have changed since the list was made)
      const veraMeta = veraReadyMeta(ps.state);
      const usable = ps.items.filter((x) => (!x.torrent || torrents) && veraItemAdultVerdict(x, veraMeta, { videoId }) === "allow");
      const now = usable.find((x) => key(hash(x.st.deepLinks.player)) === key(playing));
      // one row per quality: the stream playing for its own, else the one Play would pick at it
      const tiers = [...new Set(usable.map((x) => x.d.res))].filter((r) => r > 0).sort((a, b) => b - a);
      return tiers.map((r) => {
        const pick = now && now.d.res === r ? now : (veraPick.choose(usable.filter((x) => x.d.res === r), null, { torrents, desiredLangs: ps.options.desiredLangs }) || {}).item;
        if (!pick || (pick !== now && !veraPick.playable(pick.d))) return null;
        return {
          link: hash(pick.st.deepLinks.player),
          label: quickPlay.label(pick.d),
          detail: [pick.d.instant ? "Ready to play" : "", pick.d.size > 0 ? `${(pick.d.size / 1e9).toFixed(1)} GB` : "", pick.addon].filter(Boolean).join(" · "),
          current: pick === now,
          res: pick.d.res || 0,
          mbps: pick.d.rate > 0 ? Math.round(pick.d.rate * 10) / 10 : 0,
          // (any stream of that quality: veraQualityLink finds the TV that one)
          castable: typeof isCastableStream === "function" && usable.some((x) => x.d.res === r && isCastableStream(x)),
        };
      }).filter(Boolean);
    },
    // Vera: the lighter streams a slow connection can be offered (SlowStartSpec.lean, section 2: records and thin), copies
    // of the resolution that plays included. In the picker's order, without its own guess of the connection, each lighter
    // than all before it: so the first one that fits is the best that does, whatever the speed turns out to be.
    veraLighterStreams: (videoId, playing) => {
      const ps = phoneStreams;
      const sel = ps && ps.state && ps.state.selected;
      if (!ps || !videoId || !sel || !sel.streamPath || sel.streamPath.id !== videoId) return [];
      const hash = (link) => (String(link).startsWith("#") ? String(link) : `#${link}`);
      const key = (link) => String(link || "").split("?")[0];
      const now = ps.items.find((x) => key(hash(x.st.deepLinks.player)) === key(playing));
      if (!now) return [];
      // (18+ and the title's name as for Quality's stand-ins, veraQualityLink; none in a worse language, and only what
      // can start as soon as this one)
      const veraMeta = veraReadyMeta(ps.state);
      const tier = (x) => veraPick.langFit(x.d, ps.options).tier;
      const could = veraNamedPool(ps.items.filter((x) => isUsableStream(x, false) && veraItemAdultVerdict(x, veraMeta, { videoId }) === "allow"))
        .filter((x) => x !== now && x.d.rate > 0 && x.d.res > 0 && !(now.d.res > 0 && x.d.res > now.d.res) &&
          !x.d.offTitle && (!x.d.multiEp || now.d.multiEp) && (x.d.instant || !now.d.instant) && veraPick.playable(x.d) && tier(x) >= tier(now));
      const within = could.filter((x) => x.d.res <= ps.options.limit);
      const pool = veraLast.healthyPool(within.length ? within : could, videoId);
      const tenths = (x) => Math.round(x.d.rate * 10);
      let below = now.d.rate > 0 ? tenths(now) : Infinity;
      let last = below;
      const records = veraPick.order(pool, { ...ps.options, _net: 0 }).filter((x) => {
        const lighter = tenths(x) > 0 && tenths(x) < below;
        if (lighter) below = tenths(x);
        return lighter;
      });
      return records.filter((x, i) => {
        const keep = i === records.length - 1 || tenths(x) * 100 <= last * 85;
        if (keep) last = tenths(x);
        return keep;
      }).map((x) => ({ link: hash(x.st.deepLinks.player), label: quickPlay.label(x.d), res: x.d.res, mbps: tenths(x) / 10 }));
    },
    // Vera: the episode's streams in Best match's order, for the player to go on to when one can't play on this
    // phone (REV 56; the Quality list has one per resolution, and the stream that worked for the owner was the
    // fifth): ready-to-play and decodable ones first, the kinds that failed here before last (veraPick.failsHere).
    // Only those within the viewer's Play quality, as Play's pick and its spares (REV 59: a 1080p pick that failed
    // under a 1080p limit went on to 4K); none within it: the lowest quality listed, as Play's pick then takes.
    veraStreamOrder: (videoId) => {
      const ps = phoneStreams;
      const sel = ps && ps.state && ps.state.selected;
      if (!ps || !videoId || !sel || !sel.streamPath || sel.streamPath.id !== videoId) return [];
      const hash = (link) => (String(link).startsWith("#") ? String(link) : `#${link}`);
      const torrents = !!ps.options.torrents;
      // (P0-A #12: Play's backup rules, veraNamedPool, over copies the viewer may play now)
      const veraMeta = veraReadyMeta(ps.state);
      const listed = veraNamedPool(ps.items.filter((x) => isUsableStream(x, torrents) && veraItemAdultVerdict(x, veraMeta, { videoId }) === "allow"));
      if (!listed.length) return [];
      const within = listed.filter((x) => x.d.res <= ps.options.limit);
      const lowest = Math.min(...listed.map((x) => x.d.res));
      let pool = within.length ? within : listed.filter((x) => x.d.res === lowest);
      if (typeof veraLast !== "undefined" && veraLast.healthyPool) pool = veraLast.healthyPool(pool, videoId);
      const ordered = typeof veraPick !== "undefined" && typeof veraPick.order === "function"
        ? veraPick.order(pool, ps.options)
        : pool.slice().sort((a, b) => veraPick.rank(b.d) - veraPick.rank(a.d));
      // (REV 91: deduplicate identical torrent/release copies across scrapers so retries try distinct files)
      const seen = new Set();
      return ordered.filter((x) => {
        const dk = typeof veraPick !== "undefined" && veraPick.dedupeKey ? veraPick.dedupeKey(x) : null;
        if (dk && seen.has(dk)) return false;
        if (dk) seen.add(dk);
        return true;
      }).slice(0, 15).map((x) => hash(x.st.deepLinks.player));
    },
    // Vera: how a stream did on this device, by its label (the player page, dxbi-tv.js): failed to play, or played
    // two minutes; kept here for the picker (vera/picker/core.js, veraPick.note)
    veraPlayNote: (text, failed) => veraPick.note(veraTraitsOf(typeof veraFold === "function" ? veraFold(String(text || "")) : String(text || "")), !!failed),
    // Vera (REV 77/78): what each of veraStreamOrder's streams says it is (veraTraitsOf: codec, sound, 4K), by its link without
    // the query (scoped to links when passed so only the retry queue's streams are kept), and the same read of one label
    veraStreamTraits: (videoId, links) => {
      const ps = phoneStreams;
      const sel = ps && ps.state && ps.state.selected;
      if (!ps || !videoId || !sel || !sel.streamPath || sel.streamPath.id !== videoId) return {};
      const norm = (link) => (String(link).startsWith("#") ? String(link) : `#${link}`).split("?")[0];
      const want = Array.isArray(links) ? new Set(links.map(norm)) : null;
      const out = {};
      for (const x of ps.items) {
        const link = x.st && x.st.deepLinks && x.st.deepLinks.player;
        if (!link) continue;
        const k = norm(link);
        if (want && !want.has(k)) continue;
        out[k] = (x.d && x.d.veraTraits) || [];
      }
      return out;
    },
    // Vera (REV 92): estimated or stated Mbit/s for requested stream links (for bandwidth-aware retry order)
    veraStreamRates: (videoId, links) => {
      const ps = phoneStreams;
      const sel = ps && ps.state && ps.state.selected;
      if (!ps || !videoId || !sel || !sel.streamPath || sel.streamPath.id !== videoId) return {};
      const norm = (link) => (String(link).startsWith("#") ? String(link) : `#${link}`).split("?")[0];
      const want = Array.isArray(links) ? new Set(links.map(norm)) : null;
      const out = {};
      for (const x of ps.items) {
        const link = x.st && x.st.deepLinks && x.st.deepLinks.player;
        if (!link) continue;
        const k = norm(link);
        if (want && !want.has(k)) continue;
        if (x.d && x.d.rate > 0) out[k] = Math.round(x.d.rate * 10) / 10;
      }
      return out;
    },
    // (P0-A #6, #8, AdultSafetySpec playAnswer) One player link checked now against its own title (looked up when no
    // page holds it): "allow" | "deny" | "unavailable"; only "allow" plays. sameVideo: for a link Vera didn't pick
    // itself (Stremio's next episode), its file must match and its route must be healthy, else "unavailable"
    veraLinkVerdict: async (link, { sameVideo = false, meta, destinations } = {}) => {
      try {
        const r = await veraPlayerLinkVerdict(link, { destinations, meta: meta?.id ? meta : phoneStreams ? veraReadyMeta(phoneStreams.state) : null });
        if (r.verdict !== "allow" || !sameVideo) return r.verdict;
        const route = veraPlayerLinkRoute(link), videoId = route.videoId || route.metaId;
        if (veraLast.isFailedRoute(videoId, link)) return "unavailable";
        if (veraStreamMatchesVideo(r.st, videoId, r.meta, route.type)) return "allow";
        // (a later season's file may carry its number in the whole show: only the title's own list can tell)
        const details = r.meta || !/^(?:tt\d+|tmdb:\d+):(?:[2-9]|\d\d+):\d+$/.test(videoId) ? null : await veraAdultTitleLookup(route.type, route.metaId);
        return details && veraStreamMatchesVideo(r.st, videoId, details, route.type) &&
          !veraLast.isFailedRoute(videoId, link) ? "allow" : "unavailable";
      }
      catch (_) { return "unavailable"; }
    },
    // (what a start asks: veraAdultStartVerdict)
    veraLinkHolds: (link) => veraAdultPassHolds(link),
    veraAdultOn: () => veraAdultOptIn(),
    veraAdultTitleOf: (meta, videoId) => veraAdultTitleOf(meta, videoId),
    veraIsKids: () => !!(typeof restrict !== "undefined" && restrict && typeof restrict.kidsAge === "function" && restrict.kidsAge() && !restrict.unlocked),
    veraKidsAllowed: async (type, id) => {
      try {
        if (typeof restrict === "undefined" || !restrict || typeof restrict.kidsAge !== "function") return true;
        if (!restrict.kidsAge() || restrict.unlocked) return true;
        return !!(await restrict.decide(type, id));
      } catch (_) { return false; }
    },
    veraTraitsOfLabel: (text) => veraTraitsOf(typeof veraFold === "function" ? veraFold(String(text || "")) : String(text || "")),
    veraSoundOfLabel: (text) => veraSoundOf(typeof veraFold === "function" ? veraFold(String(text || "")) : String(text || "")),
    // (P0-A HIGH 1) What a download of [stream] keeps about itself, as phone.download's spec stores it on Android
    // (AdultSafetySpec storedAtSave): "clean" | "adult" | "legacy" (the title isn't known: checked when connected).
    // The iPhone's downloads keep the play payload, which carries it.
    veraAdultStoredOf: (stream, meta, videoId) => {
      try { return veraAdultStored(veraAdultTitleClass(meta), veraStreamAdultMarked(stream, meta, { videoId })); }
      catch (_) { return "legacy"; }
    },
    veraIsCastableStream: (entry) => (typeof isCastableStream === "function" ? isCastableStream(entry) : false),
    // Vera: the stream Quality picked, its link checked as Play's pick is (veraLink): it, else the next of
    // the same quality this device can play whose link answers with the file; null when every one was
    // checked and none answers; as picked when it isn't known here or the check can't run.
    // (REV 132) exact: that stream alone (an automatic retry already has its own order), and not kept as chosen
    // maxMbps: an offer on a slow connection, whose stand-ins may weigh no more (SlowStartSpec.lean, section 3) and may be
    // of a lower quality too. lend: the loading screen's offer, for this playback only (veraLast.lend)
    veraQualityLink: async (link, { exact = false, resumedPlaybackId, current, target, maxMbps = 0, lend = false } = {}) => {
      const castOnly = target === "Cast";
      const castOk = (x) => (typeof isCastableStream === "function" ? isCastableStream(x) : false);
      const ps = phoneStreams;
      const hash = (l) => (String(l).startsWith("#") ? String(l) : `#${l}`);
      const key = (l) => String(l || "").split("?")[0];
      // (P0-A #8, #12: the link itself is checked against its title now, wherever it came from; a copy that doesn't
      // name the title is never an automatic retry nor a same-quality stand-in)
      const veraMeta = ps ? veraReadyMeta(ps.state) : null;
      const item = ps ? ps.items.find((x) => key(hash(x.st.deepLinks.player)) === key(link)) : null;
      // (said before anything is waited for: a close or a failure meanwhile isn't the stream's they left. One offered after
      // that, for stops in the stream lent to them, is for this playback only as well)
      const lends = lend || (maxMbps > 0 && !!veraLast.lentFrom?.(ps?.state?.selected?.streamPath?.id));
      const lent = lends ? veraLast.lend(item, resumedPlaybackId) : null;
      const none = () => { veraLast.unlend?.(lent); return null; };
      if (!item) {
        const checked = await veraPlayerLinkVerdict(link, { meta: veraMeta });
        if (checked.verdict !== "allow") return null;
        return !castOnly || castOk(checked.st) ? link : null;
      }
      const videoId = ps.state?.selected?.streamPath?.id;
      if (veraItemAdultVerdict(item, veraMeta, { videoId }) !== "allow") return none();
      if (castOnly && exact && !castOk(item)) return none();
      const forTarget = (fn) => (castOnly && typeof veraPick !== "undefined" && typeof veraPick.withCasting === "function" ? veraPick.withCasting(true, fn) : fn());
      // (which copies name the title is asked of all of them, also those a TV can't play)
      const veraNamed = veraNamedPool(ps.items.filter((x) => isUsableStream(x, ps.options.torrents) && veraItemAdultVerdict(x, veraMeta, { videoId }) === "allow"));
      if (exact && item.d && item.d.offTitle && !veraNamed.includes(item)) return none();
      if (typeof veraLink === "undefined") return castOnly && !castOk(item) ? none() : link;
      // (picked for its language in the player's Audio menu: phone.veraAudioFrom)
      const asked = quickPlay.veraAudioWish;
      const wish = asked && asked.link === key(link).replace(/^#/, "") && asked.viewer === window.__dxbi?.veraViewer?.() ? asked.name : "";
      const cap = maxMbps > 0 ? Math.max(maxMbps, item.d.rate || 0) : 0;
      const standsIn = (x) => (cap ? x.d.rate > 0 && x.d.rate <= cap && x.d.res <= item.d.res : x.d.res === item.d.res);
      const samePool = veraNamed.filter((x) => (!wish || ((x.d.langs || []).includes(wish) && !asked.lacking(x))) && x !== item && standsIn(x) && forTarget(() => veraPick.playable(x.d)) && !(x.d && x.d.offTitle) && (!castOnly || castOk(x)));
      const orderOpts = castOnly ? { ...ps.options, torrents: false } : ps.options;
      const same = forTarget(() => (typeof veraPick !== "undefined" && typeof veraPick.order === "function"
        ? veraPick.order(samePool, orderOpts)
        : samePool.sort((a, b) => veraPick.rank(b.d) - veraPick.rank(a.d))));
      if (cap) same.sort((a, b) => (b.d.res === item.d.res) - (a.d.res === item.d.res));
      const candidates = exact ? [item] : [...(castOnly && !castOk(item) ? [] : [item]), ...same];
      if (!candidates.length) return none();
      const good = await veraStreamPicker.probeFirst(candidates, { budgetMs: 8000 });
      // (18+ may have been switched off while the links were checked)
      if (good) {
        const verdict = veraItemAdultVerdict(good, veraMeta, { videoId });
        if (verdict !== "allow") return none();
        // (A2: when confirming a prepared offer, re-verify any resolved redirect destination too)
        if (exact && lends && typeof veraLink !== "undefined" && typeof veraLink.resolved === "function") {
          const dest = veraLink.resolved(good.st.url || "");
          if (dest) {
            const destCheck = await veraPlayerLinkVerdict(hash(good.st.deepLinks.player), { meta: veraMeta, destinations: [dest] });
            if (destCheck.verdict !== "allow") return none();
          }
        }
        veraAdultPass(good.st.deepLinks.player, verdict);
      }
      if (!good) return none();
      if (current && !current()) none(); // (whoever asked has gone on)
      else if (!exact) {
        if (!lends) veraLast.switched(good, resumedPlaybackId); // (Vera: section 24)
        else if (good !== item) veraLast.lend(good, resumedPlaybackId);
      }
      return hash(good.st.deepLinks.player);
    },
    // Same-file HTTP(S) mirrors on a different host for an active stream (max 3), separate from veraStreamOrder/spares.
    // Checks usability, non-torrent, non-offTitle, live 18+ verdict, Kids hidden check, and route health (never marks infoHash failed).
    veraStreamMirrors: (videoId, playingLink, { target, log: emitLog = false } = {}) => {
      const ps = phoneStreams;
      const sel = ps && ps.state && ps.state.selected;
      if (!ps || !videoId || !sel || !sel.streamPath || sel.streamPath.id !== videoId) return [];
      if (typeof veraPick === "undefined" || typeof veraPick.mirrors !== "function") return [];
      const hash = (l) => (String(l).startsWith("#") ? String(l) : `#${l}`);
      const key = (l) => String(l || "").split("?")[0];
      const norm = key(hash(playingLink));
      const picked = ps.items.find((x) => x && x.st && x.st.deepLinks && key(hash(x.st.deepLinks.player)) === norm);
      if (!picked || picked.torrent) return [];
      if (typeof restrict !== "undefined" && restrict && typeof restrict.kidsAge === "function" && restrict.kidsAge() && !restrict.unlocked) {
        const mp = sel.metaPath;
        if (mp && typeof restrict.isHidden === "function" && restrict.isHidden(mp.type, mp.id)) return [];
      }
      const veraMeta = veraReadyMeta(ps.state);
      const isDead = typeof veraLast !== "undefined" && typeof veraLast.isFailedRoute === "function"
        ? (x) => veraLast.isFailedRoute(videoId, x && x.st && x.st.deepLinks && x.st.deepLinks.player)
        : () => false;
      const allowed = veraNamedPool(ps.items.filter((x) => isUsableStream(x, false) && veraItemAdultVerdict(x, veraMeta, { videoId }) === "allow"));
      const healthy = allowed.filter((x) => !isDead(x));
      const castOk = (x) => (typeof isCastableStream === "function" ? isCastableStream(x) : false);
      const found = veraPick.mirrors(healthy, picked, { ...ps.options, torrents: false, casting: target === "Cast", isCastable: castOk, max: 3 });
      if (emitLog && typeof log === "function" && typeof veraPick.mirrorStats === "function") {
        try { log("[vera:mirrors]", { event: "eligible", ...veraPick.mirrorStats(ps.items, picked, found) }); } catch (_) { /* diagnostic only */ }
      }
      return found.slice(0, 3).map((x) => hash(x.st.deepLinks.player));
    },
    veraStreamMirrorMap: (videoId, links, { target } = {}) => {
      const ps = phoneStreams;
      const sel = ps && ps.state && ps.state.selected;
      if (!ps || !videoId || !sel || !sel.streamPath || sel.streamPath.id !== videoId) return {};
      if (typeof veraPick === "undefined" || typeof veraPick.mirrors !== "function") return {};
      if (typeof restrict !== "undefined" && restrict && typeof restrict.kidsAge === "function" && restrict.kidsAge() && !restrict.unlocked) {
        const mp = sel.metaPath;
        if (mp && typeof restrict.isHidden === "function" && restrict.isHidden(mp.type, mp.id)) return {};
      }
      const hash = (l) => (String(l).startsWith("#") ? String(l) : `#${l}`);
      const key = (l) => String(l || "").split("?")[0];
      const veraMeta = veraReadyMeta(ps.state);
      const isDead = typeof veraLast !== "undefined" && typeof veraLast.isFailedRoute === "function"
        ? (x) => veraLast.isFailedRoute(videoId, x && x.st && x.st.deepLinks && x.st.deepLinks.player)
        : () => false;
      const allowed = veraNamedPool(ps.items.filter((x) => isUsableStream(x, false) && veraItemAdultVerdict(x, veraMeta, { videoId }) === "allow"));
      const healthy = allowed.filter((x) => !isDead(x));
      const castOk = (x) => (typeof isCastableStream === "function" ? isCastableStream(x) : false);
      const want = Array.isArray(links) ? links : [];
      const out = {};
      for (const rawLink of want) {
        const norm = key(hash(rawLink));
        if (!norm || Object.hasOwn(out, norm)) continue;
        const picked = ps.items.find((x) => x && x.st && x.st.deepLinks && key(hash(x.st.deepLinks.player)) === norm);
        if (!picked || picked.torrent) continue;
        const found = veraPick.mirrors(healthy, picked, { ...ps.options, torrents: false, casting: target === "Cast", isCastable: castOk, max: 3 });
        if (found.length) out[norm] = found.slice(0, 3).map((x) => hash(x.st.deepLinks.player));
      }
      return out;
    },
    } : {}),
    saveYear: () => { if (typeof __VERA_TARGET__ === "undefined" || __VERA_TARGET__ !== "mobile") { stats.flush(); if (!stats.data) stats.load(); statsPanel.saveYear(); } },
    lite,
    streamHints: (stream) => watchParty.streamHints(stream),
    async titleColourOf(url) {
      if (typeof __VERA_TARGET__ !== "undefined" && __VERA_TARGET__ === "mobile") return "";
      if (!url || !settings.posterAccent || veraAccent() === "white") return "";
      if (!titleColour.colours.has(url)) titleColour.colours.set(url, await titleColour.read(url));
      return titleColour.colours.get(url);
    },
    closeTrailer() {
      if (typeof __VERA_TARGET__ !== "undefined" && __VERA_TARGET__ === "mobile") return false;
      if (!theatre.el) return false;
      theatre.close();
      return true;
    },
    closePreview() {
      if (typeof __VERA_TARGET__ !== "undefined" && __VERA_TARGET__ === "mobile") return false;
      if (!preview.el || !preview.el.classList.contains("is-open")) return false;
      const card = preview.card;
      preview.close();
      const link = card && card.querySelector("a[href], [tabindex]");
      if (link && keyNav.on) link.focus({ preventScroll: true });
      return true;
    },
    veraEnsureCore: core,
