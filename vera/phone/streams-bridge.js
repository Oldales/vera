      async streams(field = "meta_details") {
        // (H2: who this list is for, taken before Stremio's state is awaited: a kids profile's pending read never warms
        // anything once a grown-up profile is on)
        const veraOrigin = veraStreamPicker.captureOrigin();
        const state = await core().getState(field).catch(() => null);
        const groups = state && Array.isArray(state.streams) ? state.streams : [];
        const veraSel = state && state.selected;
        const metaId = veraSel && veraSel.metaPath && veraSel.metaPath.id;
        const veraFilm = !!(veraSel && veraSel.metaPath && veraSel.metaPath.type === "movie");
        const veraVideoId = veraSel && veraSel.streamPath && veraSel.streamPath.id;
        const veraMetaObj = state && state.metaItem && state.metaItem.content && state.metaItem.content.type === "Ready" ? state.metaItem.content.content : null;
        const veraType = veraSel && veraSel.metaPath && veraSel.metaPath.type;
        if (typeof veraStreamPicker.warmTitleIdentityIfNeeded === "function") {
          await Promise.all([
            veraStreamPicker.warmTitleIdentityIfNeeded({ state, meta: veraMetaObj, type: veraType, metaId }),
            veraFilm && typeof veraStreamPicker.warmFilmYearIfNeeded === "function"
              ? veraStreamPicker.warmFilmYearIfNeeded({ state, meta: veraMetaObj, type: veraType, metaId })
              : null,
          ]);
        } else if (veraFilm && typeof veraStreamPicker.warmFilmYearIfNeeded === "function") {
          await veraStreamPicker.warmFilmYearIfNeeded({ state, meta: veraMetaObj, type: veraType, metaId });
        }
        const items = veraStreamPicker.prepareStreams({
          state, meta: veraMetaObj, type: veraType, videoId: veraVideoId, metaId,
          origin: veraOrigin, keepHidden: true, onlyThisEpisode: true, requirePlayerLink: true,
        });
        // (series merge, REV 205: the app asked this episode's streams with a split series' own episode id (alias.from)
        // for the merged show's episode on screen (alias.to). Every link is the show's episode from here on: the player
        // saves its last segment as the show's video_id, and the Quality list, the retry order and the spares look the
        // list up by the player's video id)
        const veraAlias = arguments[1] && arguments[1].alias;
        const veraAliased = !veraFilm && !!veraAlias && typeof veraAlias.to === "string" && !!veraAlias.to &&
          veraAlias.id === metaId && veraAlias.from === veraVideoId && !!veraVideoId;
        const veraShownId = veraAliased ? veraAlias.to : veraVideoId;
        if (veraAliased) {
          const dec = (p) => { try { return decodeURIComponent(p); } catch (_) { return p; } };
          for (const x of items) {
            const link = x && x.st && x.st.deepLinks && x.st.deepLinks.player;
            if (typeof link !== "string") continue;
            const q = link.indexOf("?");
            const parts = (q >= 0 ? link.slice(0, q) : link).split("/");
            // ("#/player/<stream>/<stream addon>/<meta addon>/<type>/<show>/<episode>")
            if (parts.length !== 8 || (parts[0] !== "#" && parts[0] !== "") || parts[1] !== "player") continue;
            if (dec(parts[5]) !== veraType || dec(parts[6]) !== metaId || dec(parts[7]) !== veraVideoId) continue;
            parts[7] = encodeURIComponent(veraShownId);
            x.st = { ...x.st, deepLinks: { ...x.st.deepLinks, player: parts.join("/") + (q >= 0 ? link.slice(q) : "") } };
          }
        }
        // (the list as the show's episode: what phoneStreams keeps, so its lookups and a library file's link use it)
        const veraShownState = veraAliased && state
          ? { ...state, selected: { ...veraSel, streamPath: { ...veraSel.streamPath, id: veraShownId } } }
          : state;
        const [server, library, veraCtx] = await Promise.all([
          core().getState("streaming_server").catch(() => null),
          // (REV 206: the show's episode, as the list is: the show's meta doesn't list the split's episode id, so
          // asked with it a library addon's files were never found)
          this.libraryStreams(veraShownState, items).catch(() => []).then((files) => {
            if (!files.length) return files;
            const blocked = veraStreamRules.blockedFiles();
            return files.filter((f) => !veraStreamRules.hidden({ hint: { filename: f.filename } }, blocked));
          }),
          core().getState("ctx").catch(() => null),
        ]);
        const baseOptions = {
          limit: veraPick.limit(settings.quickPlayQuality),
          fallback: settings.quickPlayFallback,
          torrents: !!(server && server.settings && server.settings.type === "Ready") || (IN_TV && settings.tvTorrents),
          desiredLangs: typeof veraDesiredLangs === "function" ? veraDesiredLangs(veraCtx && veraCtx.profile, veraMetaObj) : undefined,
        };
        const veraFromStart = !!(arguments[1] && arguments[1].fromStart);
        const veraLibSt = state && state.libraryItem && state.libraryItem.state;
        const veraResuming = !veraFromStart && !!(veraLibSt && (veraFilm || veraLibSt.video_id === veraShownId) &&
          veraLibSt.timeOffset >= 60000 && (!veraLibSt.duration || veraLibSt.timeOffset < veraLibSt.duration * 0.9)) ||
          (!veraFromStart && !!arguments[1]?.resuming);
        const veraCasting = !!(arguments[1] && arguments[1].casting);
        const veraCastable = (x) => (typeof isCastableStream === "function" ? isCastableStream(x) : false);
        const forTv = (pick) => (veraCasting ? veraPick.withCasting(true, pick) : pick());
        const sel = veraStreamPicker.selectStreams({
          items,
          videoId: veraShownId,
          metaId,
          isMovie: veraFilm,
          options: baseOptions,
          memory: metaId && !veraFilm ? quickPlay.memory(metaId) : null,
          resuming: veraResuming,
          fromStart: veraFromStart,
          hints: { useLastStream: true },
          casting: veraCasting,
        });
        const choice = sel.choice;
        const options = sel.options;
        const veraCapNow = sel.cap;
        const veraNow = sel.canQuickStart;
        // While casting, compute the best castable stream under the existing casting rules (veraPick.withCasting).
        let veraCastSel = null;
        // (and the best one in each quality Play offers there: castQualityPick in PickerSpec.lean)
        const veraCastQualities = [];
        if (veraCasting) {
          const castableItems = items.filter((x) => veraCastable(x) && !x.d?.offTitle);
          if (castableItems.length === items.length && items.length > 0) {
            veraCastSel = sel;
          } else if (castableItems.length > 0) {
            const hasNamesake = typeof veraPick.hasNamesakeOf === "function" ? veraPick.hasNamesakeOf(baseOptions, items) : undefined;
            const castHints = { useLastStream: true };
            veraCastSel = veraStreamPicker.selectStreams({
              items: castableItems,
              videoId: veraShownId,
              metaId,
              isMovie: veraFilm,
              options: { ...baseOptions, torrents: false, ...(hasNamesake !== undefined ? { hasNamesake } : {}) },
              memory: metaId && !veraFilm ? quickPlay.memory(metaId) : null,
              resuming: veraResuming,
              fromStart: veraFromStart,
              hints: castHints,
              casting: true,
            });
          }
          const veraTvMemory = metaId && !veraFilm ? quickPlay.memory(metaId) : null;
          // (a quality was asked for: "ask me" when last time's isn't there has its answer)
          const veraBestOf = (list, more) => list.length ? veraStreamPicker.selectStreams({
            items: list, videoId: veraShownId, metaId, isMovie: veraFilm,
            options: { ...baseOptions, torrents: false, fallback: "best", hasNamesake: veraPick.hasNamesakeOf(baseOptions, items), ...more },
            memory: veraTvMemory, resuming: veraResuming, fromStart: veraFromStart, hints: { useLastStream: true }, casting: true,
          }) : null;
          const veraTop = veraCastSel && veraCastSel.choice ? veraCastSel : veraBestOf(castableItems);
          const top = veraTop && veraTop.choice && veraTop.choice.item;
          if (top) for (const res of [2160, 1080, 720]) {
            const of = top.d.res === res ? veraTop : veraBestOf(castableItems.filter((x) => x.d.res === res), { limit: res, _target: res });
            const best = of && of.choice && of.choice.item;
            if (!best) continue;
            const langOf = (x) => veraPick.castLang(x, veraTvMemory, veraTop.options);
            if (best !== top && (langOf(best) < langOf(top) || (top.d.instant && !best.d.instant))) continue;
            veraCastQualities.push({ item: best, how: of.choice.how, options: of.options, cap: of.cap, target: of.target });
          }
        }
        const veraCastPick = veraCastSel && veraCastSel.choice ? veraCastSel.choice.item : null;
        // Vera (REV 91): canonical Best match order exported as integer veraRank (N..1) so StreamPicker.kt
        // matches choose()/best() identically without Kotlin changes. Failed resume routes sort after healthy ones.
        const veraOrdered = sel.ordered;
        const veraRankMap = new Map(veraOrdered.map((x, i) => [x, veraOrdered.length - i]));
        const veraDirect = !!(arguments[1] && arguments[1].direct);
        // (Track A: "[vera:pick]" in Vera's own log when the phone's pick changes, never on every identical refresh)
        forTv(() => veraPick.trace("phone", veraShownId, choice ? choice.how : null, veraOrdered, choice ? choice.item : null, options, { ordered: true, pickIdx: choice ? items.indexOf(choice.item) : -1 }));
        phoneStreams = {
          items, options, baseTorrents: baseOptions.torrents, library, state: veraShownState,
          veraPick: choice ? choice.item : null, veraHow: choice ? choice.how : null, veraCap: veraCapNow, veraTarget: sel.target,
          veraCastPick,
          veraCastQualities,
          veraCastHow: veraCastSel && veraCastSel.choice ? veraCastSel.choice.how : null,
          veraCastOptions: veraCastSel ? veraCastSel.options : null,
          veraCastCap: veraCastSel ? veraCastSel.cap : 0,
          veraCastTarget: veraCastSel ? veraCastSel.target : 0,
          videoId: veraShownId, casting: veraCasting,
        };
        // (REV 143: what each recent answer picked, kept under the answer's own number, which the screen hands back with a
        // Play started from it (its veraWant): a Play from an older answer is still logged as that answer's pick, with
        // the options, limit and target it was made under, even when a newer answer picked the same link under others)
        const veraAnswer = quickPlay.veraPhoneAnswer = (quickPlay.veraPhoneAnswer || 0) + 1;
        if (choice && choice.item && choice.item.st && choice.item.st.deepLinks) {
          const veraPicks = quickPlay.veraPhonePicks || (quickPlay.veraPhonePicks = new Map());
          veraPicks.set(veraAnswer, { key: veraShownId + "|" + String(choice.item.st.deepLinks.player || ""), how: choice.how, options, cap: veraCapNow, target: options._target });
          while (veraPicks.size > 16) veraPicks.delete(veraPicks.keys().next().value);
        }
        if (veraCastPick && veraCastPick.st && veraCastPick.st.deepLinks) {
          const veraCastPicks = quickPlay.veraPhoneCastPicks || (quickPlay.veraPhoneCastPicks = new Map());
          veraCastPicks.set(veraAnswer, { key: veraShownId + "|" + String(veraCastPick.st.deepLinks.player || ""), how: veraCastSel.choice.how, options: veraCastSel.options, cap: veraCastSel.cap, target: veraCastSel.options._target });
          while (veraCastPicks.size > 16) veraCastPicks.delete(veraCastPicks.keys().next().value);
        }
        if (veraCastQualities.length) {
          const kept = quickPlay.veraPhoneCastQualities || (quickPlay.veraPhoneCastQualities = new Map());
          kept.set(veraAnswer, veraCastQualities.map((q) => ({ ...q, key: veraShownId + "|" + String(q.item.st.deepLinks.player || "") })));
          while (kept.size > 16) kept.delete(kept.keys().next().value);
        }
        if (typeof veraSearch !== "undefined" && veraSearch.warmLanguage && metaId) {
          const mtype = veraType || (veraMetaObj && veraMetaObj.type) || "";
          veraSearch.warmLanguage(metaId, mtype).catch(() => null);
        }
        if (typeof veraTitleCountry === "function") veraTitleCountry(veraType || (veraMetaObj && veraMetaObj.type) || "", metaId).catch(() => null);
        // (Vera: its link checked ahead while the title page is open, cascading at most one step on a dead/clip verdict)
        if (veraCasting && veraCastPick) veraStreamPicker.probeAhead(veraCastPick, veraDirect ? 0 : 250, (veraCastSel && veraCastSel.spares && veraCastSel.spares[0]) || null);
        else if (choice) veraStreamPicker.probeAhead(choice.item, veraDirect ? 0 : 250, sel.spares[0] || null);
        // (settled: the title's details are in and no addon is still answering)
        const meta = state && state.metaItem && state.metaItem.content;
        const settled = !!meta && meta.type !== "Loading" && !groups.some((g) => g && g.content && g.content.type === "Loading");
        const veraEarly = !!veraNow && !!choice && choice.how !== "same" && choice.how !== "similar" && !settled;
        return {
          justPlay: settings.quickPlay,
          settled: settled || veraNow,
          // (settled can come early, for Play's own pick: this one is every addon's answer)
          allIn: settled,
          early: veraEarly,
          answer: veraAnswer,
          videoId: veraShownId || null,
          pick: choice ? items.indexOf(choice.item) : library.length ? items.length : -1,
          how: choice ? choice.how : library.length ? "library" : null,
          castPick: veraCastPick ? items.indexOf(veraCastPick) : -1,
          castQualities: veraCastQualities.map((q) => items.indexOf(q.item)),
          items: [...items.map((x) => ({
            play: x.st.deepLinks.player,
            addon: x.addon,
            // the file's own name: what tells two 1080p streams apart
            filename: veraStreamRules.fileName(x),
            canHideFile: veraStreamRules.withWrong("", veraStreamRules.fileName(x)) != null,
            label: quickPlay.label(x.d),
            // Vera: the Best match order (the list sorts by it)
            veraRank: veraRankMap.get(x) || veraPick.rank(x.d),
            // (the PREFERRED badge: every stream matching "Prefer streams with", even one over the quality cap or
            // uncached; where it goes in Best match is veraRank's alone)
            veraPrefer: typeof veraStreamRules !== "undefined" && typeof veraStreamRules.preferred === "function" && veraStreamRules.preferred(x),
            torrent: x.torrent,
            castable: veraCastable(x),
            ...x.d,
          })), ...library.map(({ library: _files, ...item }) => item)],
        };
      },
      // Audio from another copy (vera/playback/borrow-audio.js): the player's own title and episode. The list made for the
      // title page is used when it's this one's; a video started from Continue watching has none, so the page looks its
      // streams up here, as opening its title would. Not while another title's page is open: that one is on screen.
      async veraAudioList({ type, metaId, videoId, hash } = {}) {
        const viewer = window.__dxbi?.veraViewer?.();
        const of = (all, state, options) => {
          const meta = veraReadyMeta(state);
          // (what the viewer hides, or marked Wrong video since the list was made; the one that plays stays, to compare with)
          const kept = new Set(veraStreamRules.keep(all));
          const here = veraAudioKey(hash);
          const items = all.filter((x) => kept.has(x) || veraAudioKey(x.st?.deepLinks?.player) === here);
          return {
            items, viewer, videoId, options,
            opts: {
              playing: hash, torrents: !!options.torrents, desired: Array.isArray(options.desiredLangs) ? options.desiredLangs : [],
              allowed: (x) => veraItemAdultVerdict(x, meta, { videoId }) === "allow",
              playable: (d) => veraPick.playable(d), dedupe: (x) => veraPick.dedupeKey(x),
            },
          };
        };
        const ps = phoneStreams;
        const shown = ps && (ps.videoId || ps.state?.selected?.streamPath?.id);
        if (videoId && shown === videoId) return of(ps.items, ps.state, ps.options);
        const kept = quickPlay.veraAudioKept;
        if (kept && kept.videoId === videoId && kept.viewer === viewer) return of(kept.items, kept.state, kept.options);
        if (!type || !metaId || !videoId) return null;
        const read = () => core().getState("meta_details").catch(() => null);
        const is = (s) => s?.selected?.metaPath?.id === metaId && s.selected.streamPath?.id === videoId;
        let state = await read();
        const open = state?.selected?.metaPath?.id;
        if (open && open !== metaId) return null;
        if (!is(state)) {
          const path = (resource, id) => ({ resource, type, id, extra: [] });
          await core().dispatch({ action: "Load", args: { model: "MetaDetails", args: { metaPath: path("meta", metaId), streamPath: path("stream", videoId), guessStream: false } } }, "meta_details");
        }
        const until = Date.now() + 15000;
        for (;;) {
          state = await read();
          if (viewer !== window.__dxbi?.veraViewer?.()) return null;
          const now = state?.selected?.metaPath?.id;
          if (now && now !== metaId) return null;
          const groups = is(state) && Array.isArray(state.streams) ? state.streams : [];
          const meta = state?.metaItem?.content?.type;
          if (groups.length && meta && meta !== "Loading" && !groups.some((g) => g?.content?.type === "Loading")) break;
          if (Date.now() >= until) break;
          await new Promise((r) => setTimeout(r, 300));
        }
        if (!is(state)) return null;
        const meta = veraReadyMeta(state);
        const items = veraStreamPicker.prepareStreams({ state, meta, type, videoId, metaId, keepHidden: false, onlyThisEpisode: true, requirePlayerLink: true, excludeExternal: true, warm: false });
        const [server, ctx] = await Promise.all([core().getState("streaming_server").catch(() => null), core().getState("ctx").catch(() => null)]);
        const options = {
          limit: veraPick.limit(settings.quickPlayQuality), fallback: settings.quickPlayFallback,
          torrents: !!(server && server.settings && server.settings.type === "Ready"),
          desiredLangs: veraDesiredLangs(ctx && ctx.profile, meta),
        };
        if (items.length) quickPlay.veraAudioKept = { items, state, options, videoId, viewer };
        return of(items, state, options);
      },
      // [{ name, code, region }]: what other copies speak
      async veraAudioElsewhere(what) {
        const list = await this.veraAudioList(what);
        return list ? veraAudioLanguages(list.items, list.opts) : [];
      },
      // One of them, picked: the copies whose sound to try ({ url, headers }) and the player link to go on with when none
      // can be used. Asked at the tap, so that the 18+ setting is the one now. [without]: those opened that don't have it.
      async veraAudioFrom(what, name, without) {
        const list = await this.veraAudioList(what);
        if (!list) return { copies: [], link: "" };
        const lacking = veraAudioLacking(list.items, without, list.opts.dedupe);
        const item = veraAudioSwitch(list.items, name, { ...list.opts, lacking, choose: (pool) => veraPick.choose(pool, null, { ...list.options, desiredLangs: [name] }) });
        const link = item ? item.st.deepLinks.player : "";
        // (a link that turns out dead has another copy in the same quality play instead: that one must speak it too)
        quickPlay.veraAudioWish = link ? { link: veraAudioKey(link), name, viewer: list.viewer, lacking } : null;
        return { copies: veraAudioCopies(list.items, name, list.opts), link: link && !link.startsWith("#") ? "#" + link : link };
      },
      // A2: prepare a switch candidate before showing any loading-screen offer.
      // Checks usability, Kids hidden, and live 18+ verdict before probing and again after; probes sequentially (max 3/offer,
      // max 6/playback, zero parallel hedge); reuses veraLink's 60 s cache; checks resolved destination before returning.
      async veraPrepareSwitch(what, kind, opts = {}) {
        const ps = phoneStreams;
        const sel = ps && ps.state && ps.state.selected;
        const videoId = (what && what.videoId) || (sel && sel.streamPath && sel.streamPath.id) || "";
        if (!ps || !videoId || !sel || !sel.streamPath || sel.streamPath.id !== videoId) return null;
        if (typeof veraLink === "undefined" || typeof prepareSwitchCandidate !== "function") return null;
        const viewer = window.__dxbi?.veraViewer?.() || "";
        const adultOn = veraAdultOptIn();
        const mp = sel.metaPath;
        const kidsBlocked = () => {
          try {
            return typeof restrict !== "undefined" && restrict && typeof restrict.kidsAge === "function" &&
              restrict.kidsAge() && !restrict.unlocked && mp && typeof restrict.isHidden === "function" &&
              !!restrict.isHidden(mp.type, mp.id);
          } catch (_) { return true; }
        };
        if (kidsBlocked()) return null;
        const hash = (l) => (String(l).startsWith("#") ? String(l) : `#${l}`);
        const key = (l) => String(l || "").split("?")[0];
        const currentLink = opts.currentLink || (what && what.hash) || "";
        const curKey = key(hash(currentLink));
        const nowItem = ps.items.find((x) => x && x.st && x.st.deepLinks && key(hash(x.st.deepLinks.player)) === curKey);
        if (!nowItem || nowItem.torrent) return null;
        const veraMeta = veraReadyMeta(ps.state);
        const isCurrent = () => (window.__dxbi?.veraViewer?.() || "") === viewer && veraAdultOptIn() === adultOn && !kidsBlocked();
        const checkAllowed = (x) => (isCurrent() ? veraItemAdultVerdict(x, veraMeta, { videoId }) : "deny");
        const triedSet = new Set((Array.isArray(opts.tried) ? opts.tried : []).map((l) => key(hash(l))));
        if (curKey) triedSet.add(curKey);
        const isDead = typeof veraLast !== "undefined" && typeof veraLast.isFailedRoute === "function"
          ? (x) => veraLast.isFailedRoute(videoId, x && x.st && x.st.deepLinks && x.st.deepLinks.player)
          : () => false;
        const allowed = veraNamedPool(ps.items.filter((x) =>
          isUsableStream(x, false) && !isDead(x) && checkAllowed(x) === "allow" && !triedSet.has(key(hash(x.st.deepLinks.player))),
        ));
        let candidates = [];
        let lightestFallback = false;
        if (kind === "source") {
          candidates = rankSourceCandidates(allowed.filter((x) => veraPick.playable(x.d)), nowItem, {
            tried: [...triedSet],
            resolvedOf: (u) => veraLink.resolved(u),
            mirrorKeyOf: (x) => (typeof veraPick !== "undefined" && veraPick.mirrorKey ? veraPick.mirrorKey(x) : ""),
            allowSameProxy: opts.reason === "zero_bytes",
            orderFn: (l) => (typeof veraPick !== "undefined" && veraPick.order ? veraPick.order(l, { ...ps.options, torrents: false, _net: 0 }) : l),
          }).slice(0, 6);
        } else if (kind === "lighter") {
          const tier = (x) => veraPick.langFit(x.d, ps.options).tier;
          const lighterAll = allowed.filter((x) =>
            x !== nowItem && x.d.rate > 0 && x.d.res > 0 &&
            !(nowItem.d.res > 0 && x.d.res > nowItem.d.res) &&
            !(nowItem.d.rate > 0 && x.d.rate >= nowItem.d.rate) &&
            !x.d.offTitle && (!x.d.multiEp || nowItem.d.multiEp) &&
            (x.d.instant || !nowItem.d.instant) && veraPick.playable(x.d) && tier(x) >= tier(nowItem),
          );
          const within = lighterAll.filter((x) => x.d.res <= ps.options.limit);
          const pool = veraLast.healthyPool(within.length ? within : lighterAll, videoId);
          const measured = Number(opts.measuredMbps) || 0;
          const pct = opts.network === "wifi" || opts.network === "ethernet" ? 70 : 60;
          const fit = (x) => measured > 0 && Math.round(x.d.rate * 10) * 100 <= Math.round(measured * 10) * pct;
          const bestSort = (a, b) => (b.d.res - a.d.res) || (b.d.rate - a.d.rate);
          const fitting = pool.filter(fit).sort(bestSort);
          if (fitting.length) {
            candidates = fitting.slice(0, 6);
          } else if (pool.length) {
            lightestFallback = true;
            candidates = [pool.slice().sort((a, b) => a.d.rate - b.d.rate)[0]];
          }
        } else {
          return null;
        }
        if (!candidates.length) return { picked: null, probesUsed: 0 };
        const result = await prepareSwitchCandidate({
          candidates,
          prober: veraLink,
          checkAllowed,
          playbackProbesUsed: Number(opts.playbackProbesUsed) || 0,
          maxOfferProbes: 3,
          maxPlaybackProbes: 6,
          budgetMs: 6000,
          isCurrent,
        });
        if (!result.picked || !isCurrent()) return { picked: null, probesUsed: result.probesUsed };
        const playerLink = hash(result.picked.st.deepLinks.player);
        const dests = result.resolvedUrl ? [result.resolvedUrl] : [];
        if (dests.length && typeof veraPlayerLinkVerdict === "function") {
          const check = await veraPlayerLinkVerdict(playerLink, { meta: veraMeta, destinations: dests });
          if (check.verdict !== "allow" || !isCurrent()) return { picked: null, probesUsed: result.probesUsed };
        }
        const curHost = veraSourceKey(nowItem, veraLink.resolved(nowItem.st.url || "")).host;
        const candHost = veraSourceKey(result.picked, result.resolvedUrl).host;
        const sameRes = !!(nowItem.d.res > 0 && result.picked.d.res === nowItem.d.res);
        return {
          picked: {
            link: playerLink,
            label: quickPlay.label(result.picked.d),
            res: result.picked.d.res || 0,
            mbps: result.picked.d.rate > 0 ? Math.round(result.picked.d.rate * 10) / 10 : 0,
            sameRes,
            differentHost: !!(curHost && candHost && curHost !== candHost),
            lightestFallback,
            at: result.at,
          },
          probesUsed: result.probesUsed,
        };
      },
      // Playing one of those: like Just press Play, the next best are kept in case it won't play.
      // A library file: its stream from the library addon, played as this episode (so its progress
      // and Continue Watching are the show's)
      // Vera: the stream the phone showed, found by its player link (a library file: its addon and
      // name), not only its place: the list can change between the phone's fetch and the tap (more
      // addons answer, or two fetches end out of order). want missing (an older app): the place.
      // { item }, { file }, or null when it isn't listed any more
      // (P0-A #8, AdultSafetySpec playAnswer) phone.play answers a link, { veraDenied, message } when the stream may not
      // play for this viewer now (whatever the setting was when it was listed), or null only when the Play was called
      // off or a library file couldn't be read. The app never plays its own copy of the link for a denial.
      veraFind(index, want) {
        const ps = phoneStreams;
        if (!ps) return null;
        const at = ps.items[index];
        const lib = ps.library || [];
        if (!want || typeof want !== "object") return at ? { item: at } : lib[index - ps.items.length] ? { file: lib[index - ps.items.length] } : null;
        const link = (x) => x && x.st && x.st.deepLinks && x.st.deepLinks.player;
        if (want.play) {
          const item = link(at) === want.play ? at : ps.items.find((x) => link(x) === want.play);
          return item ? { item } : null;
        }
        const same = (f) => !!f && f.addon === want.addon && f.filename === want.filename;
        const file = same(lib[index - ps.items.length]) ? lib[index - ps.items.length] : lib.find(same);
        return file ? { file } : null;
      },
      async play(index, veraManual, veraWant, nextToken) {
        const veraFound = this.veraFind(index, veraWant);
        // (REV 143: the fifth argument, true when the screen's Just press Play started it early from the answer that said so)
        const veraEarly = arguments[4] === true;
        // Optional live playback destination ("Cast", "Player", ...), as 6th arg or veraWant.target
        const veraPlayTarget = (typeof arguments[5] === "string" && arguments[5]) ||
          (veraWant && typeof veraWant === "object" && typeof veraWant.target === "string" && veraWant.target) || "";
        const veraCastable = (x) => (typeof isCastableStream === "function" ? isCastableStream(x) : false);
        if (nextToken && window.__dxbiTv?.playCalledOff?.(nextToken)) return null;
        const request = { nextToken };
        const viewer = window.__dxbi?.veraViewer?.();
        const current = () => quickPlay.veraPhoneRequest === request && viewer === window.__dxbi?.veraViewer?.();
        quickPlay.veraPhoneRequest = request;
        quickPlay.veraCastQuality = null;
        const item = veraFound && veraFound.item;
        // (P0-A #8: checked under the viewer's 18+ setting now, against the title; looked up when the page hasn't it yet)
        const veraListed = phoneStreams;
        let veraMetaNow = veraReadyMeta(veraListed && veraListed.state);
        const veraEp = { videoId: veraListed && (veraListed.videoId || veraListed.state?.selected?.streamPath?.id) };
        if (item) {
          let veraAdultNow = veraItemAdultVerdict(item, veraMetaNow, veraEp);
          if (veraAdultNow !== "allow" && !veraMetaNow) {
            const mp = veraListed && veraListed.state && veraListed.state.selected && veraListed.state.selected.metaPath;
            veraMetaNow = mp ? await veraAdultTitleLookup(mp.type, mp.id) : null;
            if (!current()) return null;
            veraAdultNow = veraItemAdultVerdict(item, veraMetaNow, veraEp);
          }
          if (veraAdultNow !== "allow") {
            quickPlay.spares = []; veraLast.pending = null;
            return veraAdultDenial(veraAdultNow);
          }
          // Vera: Just press Play's own pick: its link answers with the file, else the next safe one
          let veraItem = item;
          const veraPs = phoneStreams;
          const from = location.hash;
          const veraVid = veraPs.videoId || (veraPs.state && veraPs.state.selected && veraPs.state.selected.streamPath && veraPs.state.selected.streamPath.id);
          const veraIsDead = (x) => typeof veraLast !== "undefined" && (typeof veraLast.isFailedRoute === "function"
            ? veraLast.isFailedRoute(veraVid, x.st && x.st.deepLinks && x.st.deepLinks.player)
            : (veraPs.failedRoute && veraLast.route(x.st && x.st.deepLinks && x.st.deepLinks.player) === veraPs.failedRoute));
          // (M4: a confirmed dead route is never a spare; one the viewer taps in the list still plays as it is)
          // (P0-A #8: nor one the viewer may not play now)
          const veraIsCastPick = !veraManual && !!veraPs.veraCastPick && item === veraPs.veraCastPick;
          // (the best in a quality the viewer tapped is Vera's pick too: of the answer it was shown from, else of the newest)
          const veraItemKey = veraVid + "|" + String((item.st && item.st.deepLinks && item.st.deepLinks.player) || "");
          const veraQuality = veraManual || veraPlayTarget !== "Cast" || veraIsCastPick ? null
            : ((quickPlay.veraPhoneCastQualities && veraWant && veraWant.answer && quickPlay.veraPhoneCastQualities.get(veraWant.answer)) || []).find((q) => q.key === veraItemKey)
              || (veraPs.veraCastQualities || []).find((q) => q.item === item) || null;
          // (a series goes on in the quality tapped: veraNext, castNextQuality in PickerSpec.lean)
          const veraMetaPath = veraPs.state && veraPs.state.selected && veraPs.state.selected.metaPath;
          const veraTapped = veraQuality || (veraIsCastPick && veraPlayTarget === "Cast") ? item.d.res || 0 : 0;
          if (veraTapped && veraMetaPath) quickPlay.veraCastQuality = { metaId: veraMetaPath.id, res: veraTapped };
          const veraForCast = veraPlayTarget === "Cast" || (veraPlayTarget === "" && veraIsCastPick);
          const veraUseCastRules = veraForCast || (veraPlayTarget === "" && !!veraPs.casting);
          const veraSparePool = (list) => list.filter((x) => !veraIsDead(x) && veraItemAdultVerdict(x, veraMetaNow, veraEp) === "allow" && (!veraForCast || veraCastable(x)));
          const veraSparesOf = (list, picked) => {
            const opts = veraForCast
              ? { ...((veraQuality && veraQuality.options) || veraPs.veraCastOptions || veraPs.options), torrents: false, ...(veraTapped ? { limit: veraTapped, _target: veraTapped } : {}) }
              : veraPlayTarget === "Player" && veraPs.baseTorrents !== undefined
                ? { ...veraPs.options, torrents: veraPs.baseTorrents }
                : veraPs.options;
            const pick = () => {
              const pool = veraSparePool(list);
              if (!veraTapped) return veraPick.spares(pool, picked, opts);
              // (castStandIns in PickerSpec.lean: the quality tapped first, when that costs neither the language nor a wait)
              const memory = veraMetaPath && veraMetaPath.type !== "movie" ? quickPlay.memory(veraMetaPath.id) : null;
              const langOf = (x) => veraPick.castLang(x, memory, opts);
              const good = (x) => x.d.res === veraTapped && langOf(x) >= langOf(item) && (x.d.instant || !item.d.instant);
              return [...veraPick.spares(pool.filter(good), picked, opts), ...veraPick.spares(pool.filter((x) => !good(x)), picked, opts)].slice(0, 2);
            };
            return veraUseCastRules ? veraPick.withCasting(true, pick) : pick();
          };
          let spares = veraSparesOf(veraPs.items, item);
          if (!veraManual && (item === veraPs.veraPick || item === veraPs.veraCastPick || veraQuality) && typeof veraStreamPicker !== "undefined") {
            const veraBad = new Set();
            const good = await veraStreamPicker.probeFirst([item, ...spares], { bad: veraBad, live: current, budgetMs: 12000 });
            if (!current()) return null;
            if (good) {
              veraItem = good;
              spares = veraSparesOf(veraPs.items.filter((x) => !veraBad.has(x)), good);
            }
          }
          // (18+ may have been switched off while the links were checked)
          veraAdultNow = veraItemAdultVerdict(veraItem, veraMetaNow, veraEp);
          veraAdultPass(veraItem.st.deepLinks.player, veraAdultNow);
          if (veraAdultNow !== "allow") {
            quickPlay.spares = []; veraLast.pending = null;
            return veraAdultDenial(veraAdultNow);
          }
          quickPlay.from = from;
          quickPlay.veraSparesVideoId = veraVid;
          // (Track A: the one problem-log entry for this Play, player.pick, and its trace)
          if (typeof veraPick !== "undefined" && veraPick && typeof veraPick.logPlay === "function") {
            // (REV 143: an automatic Play is the pick of the answer it was started from (veraWant.answer), with the options,
            // limit and target that answer was made under; with no answer named, the newest answer's pick when it's this)
            const veraKeyOf = item.st && item.st.deepLinks ? veraVid + "|" + String(item.st.deepLinks.player || "") : null;
            const veraFromAnswer = !veraManual && veraWant && typeof veraWant === "object" && veraWant.answer && quickPlay.veraPhonePicks
              ? quickPlay.veraPhonePicks.get(veraWant.answer) : null;
            const veraCastFromAnswer = !veraManual && veraWant && typeof veraWant === "object" && veraWant.answer && quickPlay.veraPhoneCastPicks
              ? quickPlay.veraPhoneCastPicks.get(veraWant.answer) : null;
            const veraAt = veraFromAnswer && veraKeyOf && veraFromAnswer.key === veraKeyOf ? veraFromAnswer
              : veraCastFromAnswer && veraKeyOf && veraCastFromAnswer.key === veraKeyOf ? veraCastFromAnswer
              : veraQuality ? veraQuality
              : item === veraPs.veraPick ? { how: veraPs.veraHow, options: veraPs.options, cap: veraPs.veraCap, target: veraPs.veraTarget }
              : item === veraPs.veraCastPick ? { how: veraPs.veraCastHow, options: veraPs.veraCastOptions || veraPs.options, cap: veraPs.veraCastCap, target: veraPs.veraCastTarget } : null;
            const veraHowPlayed = veraManual || !veraAt ? "manual" : veraItem !== item ? "fallback" : veraAt.how || "best";
            const veraPlayedEarly = veraEarly === true && veraHowPlayed !== "manual" && veraHowPlayed !== "fallback";
            if (veraPlayedEarly && typeof veraPick.noteEarly === "function") veraPick.noteEarly("phone", veraVid, veraItem);
            const veraLogPlay = () => veraPick.logPlay("phone.play", veraVid, veraHowPlayed, veraItem, veraPs.items, veraAt ? veraAt.options : veraPs.options, { early: veraPlayedEarly, cap: veraAt ? veraAt.cap : veraPs.veraCap, target: veraAt ? veraAt.target : veraPs.veraTarget });
            if (veraUseCastRules) veraPick.withCasting(true, veraLogPlay); else veraLogPlay();
          }
          quickPlay.play(veraItem);
          // Vera: a stream tapped in the list plays as it is, with no spares (the app opens the list again when
          // it won't play); Vera's own pick gets one more try, not two. It's kept for next time once it plays.
          quickPlay.spares = veraManual ? [] : spares.slice(0, 1);
          veraLast.playing(veraPs, veraItem, veraManual);
          return veraItem.st.deepLinks.player;
        }
        // (Vera: a library file plays as it is, section 24, once libraryLink has checked it. P0-A #8: a stream no
        // longer listed plays the link the app showed only when that link's own stream is allowed for its title now)
        quickPlay.spares = []; veraLast.pending = null;
        const file = veraFound && veraFound.file;
        if (file) return this.libraryLink(file, phoneStreams.state, veraPlayTarget).catch((err) => { log("library file", err && err.message); return null; });
        const shown = veraWant && typeof veraWant === "object" && typeof veraWant.play === "string" ? veraWant.play : "";
        if (!shown) return veraAdultDenial("unavailable");
        const veraShown = await veraPlayerLinkVerdict(shown, { meta: veraMetaNow });
        if (!current()) return null;
        return veraShown.verdict === "allow" ? shown : veraAdultDenial(veraShown.verdict);
      },
      // Vera: a Play called off before the player opened (Back on "Starting…"; link: the one phone.play
      // gave, so a newer Play isn't touched), or Continue Watching starting its own stream (no link):
      // that play isn't remembered when a player closes next, and its spares are dropped
      veraCalledOff(link, nextToken) {
        const p = veraLast.pending;
        if (nextToken && quickPlay.veraPhoneRequest?.nextToken !== nextToken) return;
        if (link && !(p && p.item && p.item.st && p.item.st.deepLinks && p.item.st.deepLinks.player === link)) return;
        quickPlay.veraPhoneRequest = null;
        veraLast.pending = null; veraLast.prev = null;
        quickPlay.spares = [];
      },
