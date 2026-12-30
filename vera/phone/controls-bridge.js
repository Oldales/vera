      async veraAiringLater() {
        if (!settings.airingRow) return null;
        const { id: viewer, stremioId } = viewers.current();
        const active = () => {
          const current = viewers.current();
          return current.id === viewer && current.stremioId === stremioId;
        };
        const built = () => !!episodes.veraFor && !episodes.loading && episodes.veraBuiltFor === episodes.veraFor;
        for (const end = Date.now() + 6000; active() && Date.now() < end;) {
          if (!episodes.loading && episodes.veraBuiltFor !== episodes.veraFor) episodes.at = 0;
          episodes.refresh();
          // (a build under way is waited for; then a second between looks, always: an empty library's build ends at
          // once, and looking again without a pause would hold the page for the whole 6 s)
          const loading = episodes.loading;
          if (loading) await Promise.race([loading.then(() => {}, () => {}), new Promise((r) => setTimeout(r, 4000))]);
          if (!active()) return null;
          if (built()) return this.airing();
          await new Promise((r) => setTimeout(r, 1000));
        }
        return null;
      },
      // Vera: kids profiles and hidden titles in the phone and iPad apps (their engine asks for each
      // title). true: it shows; false: it stays out; null: being looked up (veraDecide)
      veraSearchConfig(type) { return veraSearch.config(type); },
      veraSearchPrefs(value) { return veraSearch.prefs(value); },
      veraSearchBrowse(value, page, request) { return veraSearch.browse(value, page, request); },
      veraSearchCancel(request) { return veraSearch.cancel(request); },
      veraSearchShortcuts(query) { return veraSearch.shortcuts(query); },
      veraSearchCount(value) { return veraSearch.count(value); },
      veraSearchSpotlight(value) { return veraSearch.spotlight(value); },
      veraSearchGenres(available, kids) {
        const loading = typeof veraSearch.libraryState === "function" && (veraSearch.libraryState() === "theirs" || (typeof veraSearch.libraryOnItsWay === "function" && veraSearch.libraryOnItsWay()));
        return { viewer: viewers.current().id, genres: veraSearch.genres(available, !!kids), loading };
      },
      veraSearchPoster(type, id, failed) { return veraSearch.poster(type, id, failed); },
      veraSearchMarks(ids) { return veraSearch.marks(ids); },
      veraSearchEnrich(items, request) { return veraSearch.enrich(items, request); },
      veraSearchWatched(item, value, viewer, undo) { return veraSearch.watched(item, value, viewer, undo); },
      veraSearchList(item, add, viewer) { return veraSearch.list(item, add, viewer); },
      veraContinueDismiss(id, viewer) { return veraSearch.dismiss(id, viewer); },
      veraLibrarySearch(query, all) { return veraSearch.library(query, !!all); },
      veraFreshen() {
        // (the app back in front: the account and profile sync too, as a window's focus does on the computer;
        // the phone's hidden page never gets one, so only the 180 s poll ran it)
        try {
          cloudSync.nextLook = 0;
          cloudSync.watch();
          cloudSync.look("back");
        } catch (_) { /* the library freshen below still runs */ }
        return veraSearch.freshen();
      },
      veraLogos(type, id) { return veraSearch.logos(type, id); },
      veraMore(type, id) { return veraSearch.more(type, id); },
      veraMoreOverlay(type, items) { return veraSearch.moreOverlay(type, items); },
      veraPersonInfo(id, name) { return veraSearch.personInfo(id, name); },
      veraBrandInfo(kind, id, name) { return veraSearch.brandInfo(kind, id, name); },
      veraMoodsState() { return veraSearch.moodsState(); },
      veraMoodSearchConsent(on) { return veraSearch.setMoodSearchConsent(on === true); },
      // Vera: this profile's 18+ opt-in (refused on kids profiles); answers the Moods state
      veraAdultContent(on) { return veraSearch.setAdultContent(on === true); },
      // Save in the viewer-guarded call so a second tap reads the first write.
      async veraStreamWrong(index, want) {
        const found = this.veraFind(index, want);
        if (!found?.item || !API) return false;
        const name = veraStreamRules.fileName(found.item);
        if (name !== want?.filename) return false;
        if (sharedSettings.applying) return false;
        const current = await API.getSetting("veraStreamHide");
        if (sharedSettings.applying || (current || "") !== (settings.veraStreamHide || "")) return false;
        const value = veraStreamRules.withWrong(current, name);
        if (value == null) return false;
        await API.saveSetting("veraStreamHide", value);
        return await API.getSetting("veraStreamHide") === value;
      },
      veraMoodCreate(prompt, name, type, kids, opts) { return veraSearch.createCustomMood(prompt, name, type, !!kids, opts || null); },
      veraMoodUpdate(id, patch) { return veraSearch.updateCustomMood(id, patch || {}); },
      veraMoodSeeds(query, kids) { return veraSearch.searchMoodSeeds(query, !!kids); },
      veraMoodSuggestions(kids) { return veraSearch.moodSuggestions(!!kids); },
      veraMoodFavorite(id) { return veraSearch.toggleMoodFavorite(id); },
      veraMoodPin(id, opts) { return veraSearch.toggleMoodPin(id, opts); },
      veraMoodDelete(id) { return veraSearch.deleteCustomMood(id); },
      veraMoodRestore(undo) { return veraSearch.restoreCustomMood(undo); },
      veraMoodRows() { return veraSearch.moodRows(); },
      veraSaveLayout(data) {
        homeLayout.save({
          order: Array.isArray(data && data.order) ? data.order : [],
          hidden: Array.isArray(data && data.hidden) ? data.hidden : [],
          names: data && data.names && typeof data.names === "object" && !Array.isArray(data.names) ? data.names : {},
        });
        return { ok: true };
      },
      // Vera (main quest Phase 4): this viewer's Library categories (synced per viewer); the save answers the kept list
      veraLibraryCategories() {
        return { viewer: viewers.current().id, list: libraryCategories.list() };
      },
      veraSaveLibraryCategories(list) {
        return { ok: true, viewer: viewers.current().id, list: libraryCategories.save(list) };
      },
      } : {}),
      // Shared with desktop More Like This. All targets use the same viewer checks.
      veraVerdict(type, id) {
        return restrict.verdict(type, id);
      },
      veraDecide(type, id) {
        return restrict.decide(type, id).catch(() => false);
      },
      // The lists the apps ask the plugin for (billboard, My List, airing, Because you watched, TV2 Library/Search): only
      // what may show. Titles not known yet are looked up for at most 12 s; any still unknown stay out.
      async veraKeep(list, type) {
        const { id: viewer, stremioId } = viewers.current();
        const kidsAgeNow = () => (typeof restrict.kidsAge === "function" ? (Number(restrict.kidsAge()) || 0) : 0);
        const allowAdultNow = () => typeof veraSearch !== "undefined" && veraSearch && typeof veraSearch.allowAdult === "function" && veraSearch.allowAdult() === true;
        const adultRow = (x) => (typeof isAdultMetaRow === "function"
          ? isAdultMetaRow(x)
          : !!(x && typeof x === "object" && (
              x.adult === true || x.isAdult === true ||
              (x.behaviorHints && typeof x.behaviorHints === "object" && x.behaviorHints.adult === true) ||
              (Array.isArray(x.genres) && x.genres.some((g) => /^(?:adult|hentai|porn|xxx)$/i.test(String(g || "").trim()))) ||
              /^(?:xxx|rx)$/i.test(String(x.certification || x.rated || "").trim())
            )));
        const startKidsAge = kidsAgeNow();
        const startAllowAdult = allowAdultNow();
        const items = Array.isArray(list) ? list : [];
        const typeOf = (x) => x.type || type;
        const eligible = startAllowAdult ? items : items.filter((x) => !adultRow(x));
        const unknown = eligible.filter((x) => x && x.id && typeOf(x) && restrict.verdict(typeOf(x), x.id) === null);
        if (unknown.length) {
          let timer;
          try {
            await Promise.race([Promise.all(unknown.map((x) => this.veraDecide(typeOf(x), x.id))), new Promise((r) => { timer = setTimeout(r, 12000); })]);
          } finally {
            clearTimeout(timer);
          }
          const current = viewers.current();
          if (current.id !== viewer || current.stremioId !== stremioId || kidsAgeNow() !== startKidsAge || allowAdultNow() !== startAllowAdult) return [];
        }
        const finalAllowAdult = allowAdultNow();
        return eligible.filter((x) => x && x.id && typeOf(x) && (finalAllowAdult || !adultRow(x)) && restrict.verdict(typeOf(x), x.id) === true);
      },
      ...(typeof __VERA_TARGET__ === "undefined" || __VERA_TARGET__ === "mobile" ? {
      // What the verdicts depend on: the viewer, their age limit, the PIN given, what they hid and what
      // was let through for kids (when it changes, the apps' lists are worked out again)
      veraRules() {
        return JSON.stringify([viewers.current().id, restrict.kidsAge(), restrict.unlocked, restrict.hidden().map((x) => x.key), restrict.allowed(), veraSearch.allowAdult()]);
      },
      veraRulesSnapshot() {
        const v = viewers.current();
        return {
          viewerId: v.id || "",
          viewerName: v.name || "",
          stremioId: v.stremioId || "",
          kidsAge: restrict.kidsAge(),
          unlocked: !!restrict.unlocked,
          canAllow: !!(viewers.anyKids() && !restrict.kidsAge()),
          hidden: restrict.hidden().map((x) => (typeof x === "string" ? x : x && x.key)).filter(Boolean),
          allowed: restrict.allowed().filter(Boolean),
          adultContent: veraSearch.allowAdult(),
        };
      },
      // Vera: the ratings this page found, for the app's own lookup (REV 106 moved it there and started empty)
      veraKnownAges() {
        return ages.found(5000);
      },
      // A title's page. block: "yes" when a kids profile isn't rated for it (as the computer's "Not for
      // <name>"), "hidden" when the kids profile hid it itself (Allow with PIN can't let it through: Unhide
      // can, then its rating decides), "pending" while its rating is looked up, else "no"; Hide and Allow
      // for kids (a grown-up's button, when there's a kids profile) with their state
      veraTitle(type, id) {
        const kids = restrict.kidsAge() && !restrict.unlocked;
        const v = kids ? restrict.verdict(type, id) : true;
        return { block: v === true ? "no" : v === false ? (restrict.isHidden(type, id) ? "hidden" : "yes") : "pending", viewer: viewers.current().name || "", hidden: restrict.isHidden(type, id), allowed: restrict.isAllowed(type, id), canAllow: viewers.anyKids() && !restrict.kidsAge() };
      },
      // "Subtitles when a video starts" as it is now, for a download the app plays from its own copy (it was saved with
      // the setting of that day). languages: its subtitle files', in order; start: the one that starts, or -1
      async veraSubtitleStart(languages) {
        const ctx = await core().getState("ctx");
        const now = veraSubtitleStartOf(settings.veraSubtitlesStart, ctx && ctx.profile && ctx.profile.settings);
        return { ...now, start: veraSavedStartIndex(now, Array.isArray(languages) ? languages.map(String) : []) };
      },
      // Vera: a finished download played as its title's own (section 28, the app's VeraSaved.kt): Stremio's
      // player link for the saved file, so its time, Continue Watching, watched marks and stats are the title's.
      // [saved]: the download as the app keeps it ({ url, subtitles, type, metaId, videoId, quality, filename,
      // subtitle, veraAdult }); [next]: the episodes saved after it, in order (each one's Up next is the one after).
      // null when no addon gives the title's details (the app decides from what it saved then: AdultSafetySpec
      // savedOutcome). (P0-A #7) { veraDenied, message } when the file may not play for this viewer now: "deny" when
      // it isn't allowed, "unavailable" when its title couldn't be looked up with 18+ off. Never a link for either.
      // Whenever the title was found, every answer also carries veraAdult ("clean" | "adult", AdultSafetySpec
      // foundStored: a link becomes { link, veraAdult }, null becomes { veraAdult }) for the app to reclassify a
      // download online (Lean reclassify: legacy -> clean|adult, clean -> adult; adult stays adult). Never from a title that wasn't found.
      async veraSavedLink(saved, next) {
        if (!saved || !saved.url || !saved.type || !saved.metaId) return null;
        let metaBase = null;
        const open = await core().getState("meta_details").catch(() => null);
        const openPath = open && open.selected && open.selected.metaPath;
        const openMeta = open && open.metaItem;
        // (P0-A #7: each saved file is checked as Play checks a stream: its own name against its title, under the
        // viewer's setting now. The title from the open page when it's this one, else looked up)
        const savedStream = (d) => ({ url: d.url, name: "Vera", behaviorHints: { filename: d.filename || undefined } });
        let titleMeta = openPath && openPath.id === saved.metaId && openMeta ? veraReadyMeta({ metaItem: openMeta }) : null;
        // An addon's current answer can lose the flag this file was saved with.
        const verdictOf = (d) => d.veraAdult === "adult" && !veraAdultOptIn() ? "deny"
          : veraStreamAdultVerdict(savedStream(d), titleMeta, { videoId: d.videoId });
        // (looked up too for a download with no class yet, so a legacy one is classified while connected, and before a
        // refusal: the marker may be the title's own word, unless it was saved as adult. AdultSafetySpec lookedUp)
        const legacy = saved.veraAdult !== "clean" && saved.veraAdult !== "adult";
        if (!titleMeta && (legacy || verdictOf(saved) === "unavailable" || (saved.veraAdult === "clean" && verdictOf(saved) !== "allow"))) titleMeta = await veraAdultTitleLookup(saved.type, saved.metaId);
        // (its title can't be looked up: what it was saved as decides. AdultSafetySpec savedOnline)
        const firstVerdict = saved.veraAdult === "clean" && verdictOf(saved) === "deny" && veraAdultTitleClass(titleMeta) === "unknown" ? "unavailable" : verdictOf(saved);
        const found = veraAdultFound(veraAdultTitleClass(titleMeta), veraStreamAdultMarked(savedStream(saved), titleMeta, { videoId: saved.videoId }));
        const storedAdult = (d) => d.veraAdult === "adult" || (d === saved && found === "adult") || veraAdultTitleClass(titleMeta) === "adult";
        const withClass = (answer) => (!found ? answer : typeof answer === "string" ? { link: answer, veraAdult: found } : { ...(answer || {}), veraAdult: found });
        if (firstVerdict !== "allow") {
          quickPlay.spares = []; veraLast.pending = null;
          return withClass(veraAdultDenial(firstVerdict));
        }
        // (the addon with the title's details: the open page's, else the first installed one that has them)
        if (openPath && openPath.id === saved.metaId && openMeta) metaBase = (openMeta.addon && openMeta.addon.transportUrl) || (openMeta.request && openMeta.request.base) || null;
        if (!metaBase) {
          const ctx = await core().getState("ctx").catch(() => null);
          const addons = ctx && ctx.profile && Array.isArray(ctx.profile.addons) ? ctx.profile.addons : [];
          const serves = (a) => {
            if (typeof addonServes === "function") return addonServes(a.manifest, "meta", saved.type, saved.metaId);
            const m = a.manifest;
            if (!m || !Array.isArray(m.resources)) return false;
            const r = m.resources.find((x) => (typeof x === "string" ? x : x && x.name) === "meta");
            if (!r) return false;
            const isFull = typeof r === "object";
            const types = isFull ? (Array.isArray(r.types) ? r.types : []) : (Array.isArray(m.types) ? m.types : []);
            if (!types.includes(saved.type)) return false;
            const prefixes = isFull ? r.idPrefixes : m.idPrefixes;
            return !Array.isArray(prefixes) || !prefixes.length || prefixes.some((p) => typeof p === "string" && String(saved.metaId).startsWith(p));
          };
          const addon = addons.find((a) => a && a.manifest && a.transportUrl && !veraAdultTitleMarked(a.manifest) && serves(a));
          metaBase = addon ? addon.transportUrl : null;
        }
        if (!metaBase) return withClass(null);
        const link = async (d) => {
          const stream = {
            url: d.url,
            name: "Vera",
            title: "Downloaded" + (d.quality ? " · " + d.quality : ""),
            subtitles: (Array.isArray(d.subtitles) ? d.subtitles : []).filter((s) => s && s.url).map((s, i) => ({ id: "vera-saved-" + i, url: s.url, lang: s.lang || "und" })),
            behaviorHints: { filename: d.filename || undefined, bingeGroup: "vera-saved-" + d.metaId,
              ...(storedAdult(d) ? { veraStoredAdult: true } : {}) },
          };
          const parts = [await downloads.encode(stream), metaBase, metaBase, d.type, d.metaId, d.videoId || d.metaId];
          return "#/player/" + parts.map((p) => encodeURIComponent(p)).join("/");
        };
        // (each one the very next episode: the next number in its season; into the next season only when the
        // title's open page says the last one ends its season, so a season's unsaved episodes are never skipped)
        const content = openPath && openPath.id === saved.metaId && openMeta && openMeta.content;
        const videos = content && content.type === "Ready" && content.content && Array.isArray(content.content.videos) ? content.content.videos : null;
        const lastOf = (season) => (videos ? Math.max(0, ...videos.filter((v) => Number(v.season) === season).map((v) => Number(v.episode) || 0)) : -1);
        const chain = [saved];
        for (const d of Array.isArray(next) ? next : []) {
          const prev = chain[chain.length - 1];
          if (!d || !d.url || d.metaId !== saved.metaId || d.type !== saved.type) break;
          const sameSeason = d.season === prev.season && d.number === prev.number + 1;
          const nextSeason = d.season === prev.season + 1 && d.number === 1 && prev.number === lastOf(prev.season);
          if (!sameSeason && !nextSeason) break;
          // (P0-A #7: the queue stops before the first saved episode that may not play now)
          if (verdictOf(d) !== "allow") break;
          chain.push(d);
        }
        const links = [];
        for (const d of chain) links.push(await link(d));
        // (18+ may have been switched off meanwhile)
        const verdictNow = verdictOf(saved);
        if (verdictNow !== "allow") {
          quickPlay.spares = []; veraLast.pending = null;
          return withClass(veraAdultDenial(verdictNow));
        }
        const stopped = chain.findIndex((d) => verdictOf(d) !== "allow");
        if (stopped > 0) links.length = stopped;
        veraAdultPass(links[0], verdictNow);
        const after = {};
        links.forEach((l, i) => {
          after[l] = links[i + 1] ? {
            link: links[i + 1], title: chain[i + 1].subtitle || "Next episode",
            // (what the app saved about it, for Play Next when its title can't be looked up: AdultSafetySpec savedOutcome)
            ...(storedAdult(chain[i + 1]) ? { veraAdult: "adult" } : chain[i + 1].veraAdult === "clean" ? { veraAdult: "clean" } : {}),
          } : {};
        });
        window.__veraSaved = after;
        // (nothing kept for Play and Resume next time from this: the stream that plays is the phone's copy)
        quickPlay.spares = []; veraLast.pending = null;
        return withClass(links[0]);
      },
      // Vera: tap-time lookup of this viewer's last played route for [videoId]: { link, withheld } (link null when
      // none; withheld when Vera holds a route back on purpose, so Continue Watching mustn't play Stremio's own)
      veraLastLink(videoId) {
        const r = veraLast.resumeRoute(videoId);
        // (Track A: the lookup in Vera's own log, "[vera:resume]"; one Vera holds back is this resume's outcome, so
        // it's the problem log's player.resume too, with why: never the link)
        try {
          const why = r && r.link ? "link" : r && r.withheld ? (typeof veraLast.withheldWhy === "function" ? veraLast.withheldWhy(videoId) : "withheld") : "none";
          if (typeof log === "function") log("[vera:resume]", { step: "lookup", id: String(videoId || "").slice(0, 60), result: r && r.link ? "link" : r && r.withheld ? "withheld" : "none", why });
          const vl = typeof globalThis !== "undefined" ? globalThis.veraLog : undefined;
          if (r && !r.link && r.withheld && vl && typeof vl.add === "function") vl.add("player", "resume", { title: String(videoId || ""), pickHow: "resume", pickReason: why });
        } catch (_) { /* a diagnostic never stands in the way */ }
        return r;
      },
      // Vera: whether the viewer's stream rules hide or reject the stream in a player link (section 28): Continue
      // Watching's stream from last time isn't played when hidden or clearly mismatched for [videoId] (the title
      // page picks another). A link it can't read counts as not hidden: it plays as before. "settings": the route is fine
      // but over the viewer's quality or bitrate limit, or not playable here: the usual pick runs, the route stays usable.
      async veraLinkHidden(link, videoId, target) {
        const parts = String(link || "").split("?")[0].split("/");
        // (Track A: each answer once in Vera's own log, "[vera:resume]", and the problem log, player.resume: why, and the
        // stream's resolution and episode count when read; never the link)
        let veraD = null;
        const done = (result, why) => {
          try {
            const id = String(videoId || "");
            const outcome = result === false ? "ok" : result === true ? "routeBad" : String(result);
            if (typeof log === "function") log("[vera:resume]", { step: "validate", id: id.slice(0, 60), outcome, why, res: (veraD && veraD.res) || 0, multiEp: why === "multiEp" });
            const vl = typeof globalThis !== "undefined" ? globalThis.veraLog : undefined;
            if (vl && typeof vl.add === "function") {
              vl.add("player", "resume", { title: id, pickHow: "resume", pickReason: why, ...(veraD && veraD.res > 0 ? { res: veraD.res } : {}), ...(why === "multiEp" ? { multiEp: true } : {}) });
            }
          } catch (_) { /* a diagnostic never stands in the way of resuming */ }
          return result;
        };
        if (parts[1] !== "player" || !parts[2]) return done(false, "none");
        const decode = (part) => {
          try { return decodeURIComponent(part || ""); } catch (_) { return part || ""; }
        };
        const routeType = decode(parts[5]);
        const routeMetaId = decode(parts[6]);
        const routeVideoId = decode(parts[7]);
        const wantType = target && target.type ? String(target.type) : "";
        const wantMetaId = target && target.id ? String(target.id) : "";
        if (wantType && (!routeType || routeType !== wantType)) return done(true, "mismatch");
        if (wantMetaId && (!routeMetaId || routeMetaId !== wantMetaId)) return done(true, "mismatch");
        if (videoId != null && (!routeVideoId || routeVideoId !== String(videoId))) return done(true, "mismatch");
        // (a route that already failed for this viewer, kept across restarts: never played again)
        // (M4: one only in its few minutes' cooldown, transientRoutes, is "transient": the network's fault, not the
        // route's, so the app falls back now without failing it for the session, and it resumes once the cooldown ends)
        if (typeof veraLast !== "undefined" && veraLast && typeof veraLast.isFailedRoute === "function" &&
            veraLast.isFailedRoute(String(videoId || routeVideoId), link)) {
          return typeof veraLast.isTransientRoute === "function" && veraLast.isTransientRoute(String(videoId || routeVideoId), link) ? done("transient", "transient") : done(true, "failedRoute");
        }
        let st;
        try {
          const bytes = Uint8Array.from(atob(decodeURIComponent(parts[2])), (ch) => ch.charCodeAt(0));
          st = JSON.parse(await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate"))).text());
        } catch (err) {
          // (M3: a player route whose stream can't be read back, a corrupt payload or bad deflate, is no route to
          // play directly: the route's own fault, so it fails and the usual pick takes over)
          log("veraLinkHidden: unreadable link", err && err.message);
          return done(true, "corrupt");
        }
        if (!st || typeof st !== "object" || Array.isArray(st)) return done(true, "corrupt");
        const transport = decode(parts[3]);
        const ctx = await core().getState("ctx").catch(() => null);
        const addon = ctx && ctx.profile && Array.isArray(ctx.profile.addons) ? ctx.profile.addons.find((a) => a && a.transportUrl === transport) : null;
        const addonName = (addon && addon.manifest && addon.manifest.name) || "";
        if (addonName && typeof veraLast !== "undefined" && typeof veraLast.rememberRouteAddon === "function") {
          veraLast.rememberRouteAddon(link, addonName);
        }
        const filename = (st && st.behaviorHints && st.behaviorHints.filename) || "";
        // (L10: "Hide streams with" is the viewer's setting, not the route's fault: "settings", so the route is neither
        // failed nor dropped, and taking the word out again resumes it directly without a restart)
        if (veraStreamRules.hidden({ st, hint: { filename }, addon: addonName })) return done("settings", "hide");
        const vid = String(videoId || routeVideoId);
        const se = /^(tt\d+|tmdb:\d+):(\d{1,4}):(\d{1,4})$/.exec(vid);
        if (filename && typeof veraIsMultiEp === "function" && veraIsMultiEp(filename, se ? Number(se[2]) : undefined, se ? Number(se[3]) : undefined)) {
          return done(true, "multiEp");
        }
        // (the title page's meta, when it's this title's: aliases for the episode check, a runtime for the bitrate)
        let meta = null;
        let video = null;
        try {
          const md = await core().getState("meta_details").catch(() => null);
          const cur = md && md.metaItem && md.metaItem.content && md.metaItem.content.type === "Ready" ? md.metaItem.content.content : null;
          if (cur && (!routeType || cur.type === routeType) && (!routeMetaId || cur.id === routeMetaId) &&
              (cur.id === vid || (Array.isArray(cur.videos) && cur.videos.some((v) => v && v.id === vid)))) {
            meta = cur;
            video = Array.isArray(cur.videos) ? cur.videos.find((v) => v && v.id === vid) || null : null;
            const aliases = se && typeof veraSearch !== "undefined" && typeof veraSearch.cachedEpisodeAliases === "function"
              ? veraSearch.cachedEpisodeAliases(se[1], Number(se[2]), cur.videos)
              : null;
            if (aliases) meta = { ...cur, veraAliases: aliases };
          }
        } catch (_) { /* validate with videoId alone */ }
        // (P0-A #3: the title's adult status is kept with the route: the open page's details when they're this
        // title's, else looked up. Not allowed now: "settings": the route is fine; the usual, filtered pick runs and
        // turning 18+ back on resumes it. Not known with 18+ off: "transient": the app falls back now, the route stays)
        let veraAdultMeta = meta;
        let veraAdult = veraStreamAdultVerdict(st, veraAdultMeta, { videoId: vid });
        if (veraAdult !== "allow" && !veraAdultMeta) {
          veraAdultMeta = await veraAdultTitleLookup(routeType || wantType, routeMetaId || wantMetaId);
          veraAdult = veraStreamAdultVerdict(st, veraAdultMeta, { videoId: vid });
        }
        if (veraAdult === "deny") return done("settings", "adult");
        if (veraAdult !== "allow") return done("transient", "adultUnknown");
        // (L1: with the route's own type, so a tmdb: film with no title page open is read by a film's rules)
        if (vid && typeof veraStreamMatchesVideo === "function" && !veraStreamMatchesVideo(st, vid, meta, routeType || wantType)) {
          // (a later season's file may carry its number in the whole show, "S01E33" for S2E5, as the Streams list knows:
          // with no details at hand they're looked up before the route is taken for another episode's)
          const details = meta || !se || Number(se[2]) < 2 ? null : veraAdultMeta || await veraAdultTitleLookup(routeType || wantType, routeMetaId || wantMetaId);
          if (!details || !veraStreamMatchesVideo(st, vid, details, routeType || wantType)) return done(true, "mismatch");
        }
        // (M1: within this viewer's limits now. A route over "Highest quality to pick", above "Biggest stream to pick"
        // or not playable on this device goes to the usual pick, which can still choose it when nothing listed fits.
        // "settings", not true: the route itself is fine, so it's neither failed nor dropped; raised limits play it again)
        if (typeof describeStream === "function") {
          let d = null;
          try {
            const rt = typeof veraRuntimeSec === "function" ? veraRuntimeSec(meta, video, routeType || (meta && meta.type)) : {};
            // (described as the Streams list describes it, so the usual pick and this agree)
            d = describeStream(String(st.name || ""), `${st.name || ""}\n${st.description || st.title || ""}`, { filename, ...rt });
          } catch (_) { d = null; }
          if (d) {
            veraD = d;
            const limit = typeof veraPick !== "undefined" && typeof veraPick.limit === "function"
              ? veraPick.limit(typeof settings !== "undefined" && settings ? settings.quickPlayQuality : 0) : Infinity;
            if (d.res > 0 && d.res > limit) return done("settings", "limit");
            const cap = typeof veraPick !== "undefined" && veraPick && typeof veraPick.cap === "function" ? veraPick.cap() : 0;
            // (M3: the same test as the usual pick, veraPick.capTier: 15% headroom only for an estimated rate; a stated
            // 28 Mbit/s is over a 25 Mbit/s cap)
            if (cap > 0 && typeof veraPick.capTier === "function" && veraPick.capTier(d, cap) === 0) return done("settings", "cap");
            if (typeof veraPick !== "undefined" && veraPick && typeof veraPick.playable === "function" && !veraPick.playable(d)) return done("settings", "playable");
          }
        }
        // (18+ may have been switched off while the episode was looked up)
        const veraAdultLast = veraStreamAdultVerdict(st, veraAdultMeta, { videoId: vid });
        if (veraAdultLast !== "allow") return done(...(veraAdultLast === "deny" ? ["settings", "adult"] : ["transient", "adultUnknown"]));
        return done(false, "ok");
      },
      veraSyncServer(action, value) { return veraSyncServer(action, value); },
      async veraDeleteData(action, account) {
        const result = await veraDeleteData(action, account);
        return result.deleted ? { ...result, text: veraDeletedText(result) } : result;
      },
      veraSyncVault(action, key, account) { return veraSyncVault(action, key, account); },
      // (REV 144: Settings' "Forget failed stream kinds": how many kinds Play was skipping on this phone, then none)
      veraForgetPlayFails() { return { skipped: veraPick.forgetFails() }; },
      veraHide(type, id, name, poster, hidden) {
        // The title page toggles. A hold menu's action and Undo each have a fixed goal.
        if (typeof hidden === "boolean" && hidden === restrict.isHidden(type, id)) return { hidden };
        const nextHidden = restrict.toggleHidden({ type, id, name: name || "", poster: poster || "" });
        // RecSys v3: hiding a title ("Not interested") records a negative taste signal; unhiding (Undo) clears it (non-kids)
        if (typeof veraSearch !== "undefined" && typeof veraSearch.noteForYouSignal === "function") {
          const cur = typeof viewers !== "undefined" && viewers.current ? viewers.current() : null;
          if (cur && !cur.kids) {
            veraSearch.noteForYouSignal(cur.id, nextHidden
              ? { kind: "dislike", type, id, name: name || "" }
              : { kind: "clearDislike", type, id });
          }
        }
        return { hidden: nextHidden };
      },
      // Allow for kids: a grown-up's button switches it; on a kids profile ("Allow with PIN") it needs
      // the parental PIN when one is set, and only lets the title through
      async veraAllow(type, id, pin) {
        if (restrict.kidsAge()) {
          const asked = this.veraPinFor();
          const ok = await this.veraPin(pin);
          if (!ok.ok) return ok;
          if (this.veraPinFor() !== asked) return { needPin: true };
          if (!restrict.isAllowed(type, id)) restrict.toggleAllowed(type, id);
          return { ok: true, allowed: true };
        }
        return { ok: true, allowed: restrict.toggleAllowed(type, id) };
      },
      // Vera (REV 123 / Share v2): Share your setup (vera/sync/share.js; the screens are VeraShare.kt). Each answers { error, reason }
      // when it can't
      veraShareState() { return veraShare.state(); },
      veraShareOptions(next) { return veraShare.updateOptions(next); },
      veraShareCode() { return veraShare.makeCode(); },
      veraShareCodeState(code) { return veraShare.codeState(code); },
      veraShareApprove(code, memberPub) { return veraShare.approve(code, memberPub); },
      veraShareDeny(code) { return veraShare.deny(code); },
      veraShareCancel(code) { return veraShare.cancel(code); },
      veraShareKeep(member, keep) { return keep ? Promise.resolve({ error: "To turn updates back on, share a new code so they can approve it.", reason: "keepEscalation" }) : veraShare.turnOffKeep(member); },
      veraShareStop(member) { return veraShare.stop(member); },
      veraShareLeave(owner) { return veraShare.disconnect(owner, true); },
      veraSharePeek(code) { return veraShare.peek(String(code || "")); },
      veraShareClaim(code) { return veraShare.claim(String(code || "")); },
      veraShareClaimState(code) { return veraShare.claimState(String(code || "")); },
      veraShareDisconnect(owner, removeAddons) { return veraShare.disconnect(owner, removeAddons !== false); },
      veraShareIncomingKeepOff(owner) { return veraShare.turnOffIncomingKeep(owner); },
      veraShareStep(owner, step) { return veraShare.step(String(owner || ""), String(step || "")); },
      veraShareSync() { return veraShare.sync(); },
      // Settings and Addons on a kids profile: closed until the parental PIN is given (it then stays open,
      // titles included, until the viewer changes, as on the computer)
      veraLocked() {
        return !!restrict.kidsAge() && !restrict.unlocked;
      },
      async veraUnlock(pin) {
        if (!this.veraLocked()) return { ok: true };
        const asked = this.veraPinFor();
        const ok = await this.veraPin(pin);
        if (!ok.ok) return ok;
        // (in the same step as the unlock: the viewer can change between veraPin's answer and here)
        if (this.veraPinFor() !== asked) return { needPin: true };
        restrict.unlocked = true;
        return ok;
      },
      // who a PIN is given for: checking it takes a moment, and it opens nothing for the next one (ViewerSafetySpec.lean)
      veraPinFor() {
        return JSON.stringify([viewers.current().id, typeof accountSession !== "undefined" && accountSession ? accountSession.epoch : 0]);
      },
      // the parental PIN: { ok } with no PIN set or the right one, else { needPin } or { wrongPin }
      async veraPin(pin) {
        const saved = store.get("parentPin", null);
        if (!saved) return { ok: true };
        const wait = typeof parentPin.lockoutRemaining === "function" ? parentPin.lockoutRemaining() : 0;
        if (wait > 0) return { wrongPin: true, locked: true, retryAfterMs: wait };
        if (pin == null || pin === "") return { needPin: true };
        const asked = this.veraPinFor();
        const res = typeof parentPin.verify === "function"
          ? await parentPin.verify(pin, saved)
          : { ok: (await parentPin.hash(String(pin).replace(/\s/g, ""))) === saved };
        if (!res.ok) return { wrongPin: true, ...(res.locked ? { locked: true, retryAfterMs: res.retryAfterMs } : {}) };
        if (this.veraPinFor() !== asked) return { needPin: true };
        return { ok: true };
      },
