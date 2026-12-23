  // ---------------------------------------------------------------------------
  // Because you watched: popular titles sharing genres with the last thing this viewer watched.
  // Cinemeta needs no key, and works out which titles match from public lists, so nothing about
  // the viewer's library leaves the device beyond the id of that one title.
  // ---------------------------------------------------------------------------
  const forYou = {
    el: null,
    built: null,
    loading: null,
    MAX: 20,
    KEEP: 6 * 3600e3,
    // Vera (RecSys v3): bump version so every device rebuilds For you / New for you with multi-interest slate ranking
    VERSION: 12,
    // Vera (REV 167, RecommendationSpec.lean section 13): each viewer's last Home pull-to-refresh: a list made before it is
    // never shown again on this device, the copy the profile's devices share and one a later sync brings included
    pulledAt: new Map(),
    BASE: "https://v3-cinemeta.strem.io",

    _histMap: null,
    _histList: null,
    history() {
      const accountLibrary = viewerLibrary.on();
      const profile = !accountLibrary && veraStremio.on() ? viewers.current().stremioId : null;
      const rawMap = typeof viewerLibrary._rawRead === "function" ? viewerLibrary._rawRead(profile) : viewerLibrary.raw(profile);
      if (!accountLibrary) {
        if (this._histMap === rawMap && this._histList) return this._histList.slice();
        const arr = [...rawMap.values()];
        this._histMap = rawMap;
        this._histList = arr;
        return arr.slice();
      }
      const out = [];
      for (const item of rawMap.values()) {
        if (!viewerLibrary.mine(item._id)) continue;
        if (!viewerLibrary.shared(item._id)) { out.push(item); continue; }
        // Shared titles carry the last viewer's Stremio progress. Use only this viewer's saved play.
        const own = viewerProgress.get(item._id);
        out.push({ ...item, state: Number.isFinite(own?.at) ? {
          lastWatched: new Date(own.at).toISOString(),
          duration: own.d,
          overallTimeWatched: own.t,
          timesWatched: viewerProgress.finished(own) ? 1 : 0,
        } : {} });
      }
      return out;
    },

    seed() {
      const list = this.history().filter((i) => /^tt/.test(i._id) && (i.type === "movie" || i.type === "series"));
      // Vera (REV 122): not one marked not watched, and by how much of it was watched too: an episode yesterday doesn't
      // come before the series finished the day before
      const cur = viewers.current();
      const now = Date.now(), marks = veraWatch.marks(cur.id), at = (i) => Date.parse(i.state.lastWatched) || 0;
      const sigs = typeof veraSearch !== "undefined" && typeof veraSearch.forYouSignalsFor === "function"
        ? veraSearch.forYouSignalsFor(cur.id, cur.stremioId || null)
        : null;
      const dismissed = (i) => !!(sigs && typeof veraSearch.tasteIsDismissed === "function" && veraSearch.tasteIsDismissed(i, sigs[i._id], now, marks));
      const weigh = (i) => Math.max(0.02, veraWatch.engaged(i, now, marks)) * 0.5 ** (Math.max(0, now - at(i)) / (14 * 86400000));
      const watched = list.filter((i) => i.state && i.state.lastWatched && !veraWatch.unmarked(i, marks) && !dismissed(i))
        .map((i) => ({ i, w: weigh(i) })).sort((a, b) => b.w - a.w || at(b.i) - at(a.i)).map((x) => x.i)[0];
      if (watched) return watched;
      const savedTime = (i) => Date.parse(i._mtime || i._ctime || "") || 0;
      const saved = list.filter((i) => !i.removed && !i.temp && !dismissed(i) && !(i.state && i.state.lastWatched && veraWatch.unmarked(i, marks))).sort((a, b) => savedTime(b) - savedTime(a))[0];
      if (saved) return saved;
      // RecSys v3: allow a brand-new profile's first explicit "More like this vibe" likes to bootstrap For You
      if (sigs && !this.isKidsViewer(cur) && typeof veraSearch !== "undefined" && typeof veraSearch.activeLikedIds === "function") {
        let bestLike = null, bestAt = 0;
        const likedIds = veraSearch.activeLikedIds(cur.id, cur.stremioId || null, sigs);
        for (const id of likedIds) {
          const rec = sigs[id];
          if (!rec || (rec.type !== "movie" && rec.type !== "series")) continue;
          const t = Number(rec.likedAt) || 0;
          if (t >= bestAt) { bestAt = t; bestLike = { _id: id, type: rec.type, name: rec.name || "", _liked: true }; }
        }
        if (bestLike) return bestLike;
      }
      return null;
    },

    // Titles on both genre lists come first: they're the closest match. (REV 167: `cap` keeps a franchise to its share
    // of the row, as Vera's own list does, before the row is cut to MAX)
    pick(lists, skip, cap = (list) => list) {
      const hits = new Map();
      for (const list of lists) for (const m of list) {
        if (!m || !m.id || skip.has(m.id)) continue;
        const hit = hits.get(m.id) || { m, n: 0 };
        hit.n += 1;
        hits.set(m.id, hit);
      }
      return cap([...hits.values()].sort((a, b) => b.n - a.n).map((h) => h.m)).slice(0, this.MAX);
    },

    isKidsViewer(cur = null) {
      const v = cur || (typeof viewers !== "undefined" && viewers && typeof viewers.current === "function" ? viewers.current() : null);
      const fromRestrict = typeof restrict !== "undefined" && restrict && typeof restrict.kidsAge === "function" ? (Number(restrict.kidsAge()) || 0) : 0;
      if (typeof viewerIsRestricted === "function") return viewerIsRestricted(v, fromRestrict);
      if (fromRestrict > 0) return true;
      if (!v || typeof v !== "object") return false;
      const maxAge = typeof v.maxAge === "boolean" ? 0 : Number(v.maxAge);
      return !!v.kids || (Number.isFinite(maxAge) && maxAge > 0);
    },

    allowAdultNow() {
      if (this.isKidsViewer()) return false;
      return typeof veraSearch !== "undefined" && veraSearch && typeof veraSearch.allowAdult === "function" && veraSearch.allowAdult() === true;
    },

    isAdultRow(row) {
      if (typeof isAdultMetaRow === "function") return isAdultMetaRow(row);
      if (typeof veraSearch !== "undefined" && veraSearch && typeof veraSearch.isAdultItem === "function") return veraSearch.isAdultItem(row);
      if (!row || typeof row !== "object") return false;
      if (row.adult === true || row.isAdult === true) return true;
      if (row.behaviorHints && typeof row.behaviorHints === "object" && row.behaviorHints.adult === true) return true;
      if (Array.isArray(row.genres) && row.genres.some((g) => /^(?:adult|hentai|porn|xxx)$/i.test(String(g || "").trim()))) return true;
      return /^(?:xxx|rx)$/i.test(String(row.certification || row.rated || "").trim());
    },

    // With a TMDB key: TMDB's real "people who watched this also watched" list
    async recommended(seed) {
      if (!apiKey("tmdbKey")) return null;
      // Vera (REV 127): through Search's TMDB client (one key resolver, bearer or v3 key, no key in errors).
      // Its paths have no leading "/": it builds https://api.themoviedb.org/3/<path>
      if (typeof veraSearch === "undefined" || !veraSearch || typeof veraSearch.get !== "function") return null;
      const allowAdult = this.allowAdultNow();
      const get = (path, params) => Promise.resolve().then(() => veraSearch.get(path, params || {})).catch(() => null);
      const kind = seed.type === "movie" ? "movie" : "tv";
      const found = await get(`find/${encodeURIComponent(seed._id)}`, { external_source: "imdb_id" });
      const first = found && found[`${kind}_results`] && found[`${kind}_results`][0];
      if (!first) return null;
      const recs = await get(`${kind}/${first.id}/recommendations`);
      const results = ((recs && recs.results) || []).filter((r) => r && r.id && (allowAdult || !this.isAdultRow(r))).slice(0, this.MAX + 10);
      if (!results.length) return null;
      const ids = await Promise.all(results.map((r) => get(`${kind}/${r.id}/external_ids`)));
      return results.map((r, i) => ({
        id: ids[i] && ids[i].imdb_id,
        name: r.title || r.name,
        poster: r.poster_path ? `https://image.tmdb.org/t/p/w342${r.poster_path}` : "",
        year: String(r.release_date || r.first_air_date || "").slice(0, 4),
        ...(this.isAdultRow(r) ? { adult: true } : {}),
      })).filter((m) => m.id && (allowAdult || !this.isAdultRow(m)));
    },

    async load(seed, sig) {
      const run = this.run = {};
      const owner = viewers.current();
      const startAdultOn = typeof veraSearch !== "undefined" && typeof veraSearch.allowAdult === "function" && veraSearch.allowAdult();
      const startSig = this.sig(owner.id, seed._id);
      const active = () => {
        const current = viewers.current();
        return this.run === run && current.id === owner.id && current.stremioId === owner.stremioId && this.sig(owner.id, seed._id) === startSig;
      };
      const started = Date.now(), had = this.savedRaw(sig);
      const finish = (data, ttl = 0, share = true) => {
        if (!active()) return;
        // (Vera, REV 117: another device or app made this profile's list while this one was being made: that one stays.
        // REV 134: a fallback never replaces Vera's own list, however old, and Vera's list replaces a newer fallback)
        const incomingVera = this.isVera(data);
        const there = this.savedRaw(sig);
        const thereVera = this.isVera(there);
        const newerThere = !!(there && there.t >= started && (!had || there.t !== had.t));
        if (there && ((!incomingVera && thereVera) || (newerThere && !(incomingVera && !thereVera)))) {
          this.built = null;
          scheduleSync();
          return;
        }
        const savedAt = ttl && ttl < this.KEEP ? Date.now() - this.KEEP + ttl : Date.now();
        // (REV 167: `made`, when it was made, after the viewer's last pull even on the same millisecond: stampMade)
        const pulled = this.pulledAt.get(owner.id);
        const made = { sig, profile: owner.stremioId || null, t: savedAt, ...data, made: Math.max(Date.now(), pulled === undefined ? 0 : pulled + 1), vera: this.VERSION };
        try { localStorage.setItem("dxbi.forYou", JSON.stringify(made)); } catch (_) { /* full */ }
        // Vera (REV 117): and for the profile's other devices and apps, which show this list instead of making their own.
        // (REV 134: a fallback made because TMDB failed with a key stays on this device: it would replace the others' lists;
        // adultContent is device-local, so an opted-in 18+ list never syncs to other devices either)
        if ((incomingVera || made.keyless) && share && !startAdultOn && this.shareable(made)) store.set(this.sharedKey(owner.id), made);
        this.built = null;
        scheduleSync();
      };
      try {
        // Vera (REV 117): another device or app may have made this profile's list already: Vera's sync service is
        // asked first (for a few seconds at most), and a list from it is shown rather than made again here
        // (REV 167: after a pull, only one made since then)
        if (typeof cloudSync !== "undefined" && cloudSync.on() && Date.now() - (cloudSync.lastOk || 0) > 60e3) {
          await Promise.race([Promise.resolve(cloudSync.run()).catch(() => {}), new Promise((resolve) => setTimeout(resolve, 5000))]);
          if (!active()) return;
          if (this.saved(sig)) { this.built = null; scheduleSync(); return; }
        }
        const history = this.history();
        const hiddenEntries = store.get(viewers.key("hidden"), null) || [];
        const hiddenIds = hiddenEntries.map((x) => String(x.key).split(":").slice(1).join(":"));
        const hiddenNames = [...hiddenEntries].sort((a, b) => (Number(b && b.at) || 0) - (Number(a && a.at) || 0)).map((x) => String((x && x.name) || "").trim()).filter(Boolean);
        const vera = await veraSearch.forYou(history, hiddenIds, 30, 20, hiddenNames, active).catch((err) => { log("for you (Vera) failed", err && err.message); return null; });
        if (!active()) return;
        if (vera && vera.list.length) {
          finish({ name: vera.name, list: vera.list, fresh: vera.fresh || [], source: "vera", keyless: false }, (vera.aiFailed || vera.vectorFailed) ? 10 * 60e3 : 0, !vera.vectorFailed);
          return;
        }
        const json = (path) => fetch(`${this.BASE}${path}`, { signal: AbortSignal.timeout(10000) }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
        const real = await this.recommended(seed).catch(() => null);
        if (!active()) return;
        const meta = real && real.length ? null : await json(`/meta/${seed.type}/${encodeURIComponent(seed._id)}.json`);
        if (!active()) return;
        const genres = ((meta && meta.meta && (meta.meta.genres || meta.meta.genre)) || []).slice(0, 2);
        const lists = await Promise.all(genres.map((g) => json(`/catalog/${seed.type}/top/genre=${encodeURIComponent(g)}.json`)));
        // Vera (RecommendationSpec.lean, dismissed_never_recommended): nor a title dismissed on Home, library row or not
        const dismissedIds = typeof veraSearch !== "undefined" && typeof veraSearch.activeDismissedIds === "function"
          ? veraSearch.activeDismissedIds(owner.id, owner.stremioId || null, history)
          : new Set();
        const skip = new Set([seed._id, ...history.map((item) => item._id), ...hiddenIds, ...dismissedIds]);
        // (REV 167: the fallback keeps REV 166's franchise cap too: TMDB's list for a One Piece episode is its films)
        const capped = typeof veraTaste !== "undefined" && typeof veraTaste.tasteCapFranchises === "function"
          ? (ms) => veraTaste.tasteCapFranchises(ms, new Set(history.filter((i) => i.state && i.state.lastWatched).map((i) => veraTaste.tasteStem(i.name)).filter(Boolean)), (m) => m.name)
          : undefined;
        const list = this.pick(real && real.length ? [real] : lists.map((l) => (l && l.metas) || []), skip, capped)
          .filter((m) => startAdultOn || !this.isAdultRow(m))
          .map((m) => ({
            _id: m.id,
            type: seed.type,
            name: m.name,
            poster: m.poster,
            year: String(m.year || m.releaseInfo || "").slice(0, 4),
            ...(this.isAdultRow(m) ? { adult: true } : {}),
          }));
        // (REV 127: with no TMDB key this is the list there is, for every device; with one, TMDB failed: tried again in 10 minutes)
        const keyless = !apiKey("tmdbKey");
        finish({ name: seed.name, list, source: "fallback", keyless }, keyless ? 0 : 10 * 60e3);
      } finally {
        if (this.run === run) this.loading = null;
      }
    },

    sig(ownerId, seedId) {
      // (a list made with the semantic lists or adult opt-in on is another list: neither switch position shows the other's)
      const vecSuffix = settings && settings.veraVectorForYou === true ? "|vfy" : "";
      const adultSuffix = typeof veraSearch !== "undefined" && typeof veraSearch.allowAdult === "function" && veraSearch.allowAdult() ? "|ad" : "";
      const base = `${ownerId}|${seedId}${vecSuffix}${adultSuffix}`;
      const rerankOn = typeof veraAi !== "undefined" && typeof veraAi.rerankEnabled === "function"
        ? veraAi.rerankEnabled()
        : (!!String(settings.veraOpenRouterKey || "").trim() && settings.veraAiRerank !== false);
      if (!rerankOn) return base;
      const tag = typeof veraAi !== "undefined" && typeof veraAi.cacheTag === "function" ? veraAi.cacheTag() : "";
      if (tag) return `${base}|${tag}`;
      const aiKey = String(settings.veraOpenRouterKey || "").trim();
      if (!aiKey) return base;
      let h = 0;
      for (let i = 0; i < aiKey.length; i++) h = (h * 31 + aiKey.charCodeAt(i)) >>> 0;
      const model = String(settings.veraAiModel || "").trim() || (typeof veraAi !== "undefined" && veraAi.DEFAULT_MODEL) || "typesafe/jev-1.14";
      return `${base}|ai:${h.toString(36)}:${model}`;
    },

    // Vera (REV 117): the profile's list as its devices share it (forYou:<viewer>, through Vera's sync service)
    sharedKey(viewerId) { return `forYou:${viewerId}`; },
    shareable(data) {
      const json = JSON.stringify(data);
      const size = typeof TextEncoder === "function" ? new TextEncoder().encode(json).length : json.length * 3;
      return typeof store !== "undefined" && typeof store.set === "function" && size <= 90 * 1024;
    },

    // Vera (REV 127): a list Vera made (not dx.bi's fallback). Lists saved before REV 127 say so by having "fresh"
    isVera(data) {
      if (!data) return false;
      if (data.source === "vera") return true;
      if (data.source === "fallback") return false;
      return Array.isArray(data.fresh); // legacy REV <=126 records
    },

    // Vera (RecommendationSpec.lean, dismissed_never_recommended): the profile's list as Home shows it: its stored copy
    // (savedRaw) without the titles dismissed since it was made, which a list kept for hours would still show
    saved(sig) {
      const data = this.savedRaw(sig);
      if (!data) return data;
      const allowAdult = this.allowAdultNow();
      let out = data;
      if (!allowAdult) {
        const cleanList = Array.isArray(out.list) ? out.list.filter((x) => !this.isAdultRow(x)) : out.list;
        const cleanFresh = Array.isArray(out.fresh) ? out.fresh.filter((x) => !this.isAdultRow(x)) : out.fresh;
        if (cleanList !== out.list || cleanFresh !== out.fresh) out = { ...out, list: cleanList, fresh: cleanFresh };
      }
      if (typeof veraSearch === "undefined" || typeof veraSearch.withoutDismissed !== "function") return out;
      const cur = viewers.current();
      try { return veraSearch.withoutDismissed(out, cur.id, cur.stremioId || null, () => this.history()); } catch (_) { return out; }
    },

    // Vera (REV 167, shownAfterPull): whether a list was made after the viewer's last pull (a list from before REV 167
    // has no `made`: its time stands for it)
    afterPull(viewer, data) {
      const pulled = this.pulledAt.get(viewer);
      if (pulled === undefined) return true;
      if (Date.now() - pulled >= this.KEEP) { this.pulledAt.delete(viewer); return true; } // every list from before it is gone
      const made = Number.isFinite(data.made) ? data.made : data.t;
      return pulled < made;
    },

    // Vera (REV 167): a pull on Home asks for the viewer's list again
    pull(viewer) {
      this.pulledAt.set(viewer, Date.now());
      this.built = null;
      this.loading = null;
      this.run = {};
    },

    savedRaw(sig) {
      const cur = viewers.current();
      const allowAdult = this.allowAdultNow();
      // (REV 127: a fallback made for want of a TMDB key is made again once there's one; one made because TMDB failed
      // with a key is kept for its 10 minutes)
      const hasTmdb = !!apiKey("tmdbKey");
      const ok = (data) => {
        const valid = data && data.sig === sig && (allowAdult || !/(?:^|\|)ad(?:\||$)/.test(String(data.sig || ""))) && data.profile === (cur.stremioId || null) && data.vera === this.VERSION && Date.now() - data.t < this.KEEP &&
          this.afterPull(cur.id, data) ? data : null;
        if (valid && hasTmdb && !this.isVera(valid) && valid.keyless !== false) return null;
        return valid;
      };
      let local = null;
      try { local = ok(JSON.parse(localStorage.getItem("dxbi.forYou") || "null")); } catch (_) { local = null; }
      // (the one another device or app made for this profile comes first: whichever made it last, every device shows it;
      // REV 127: but never another's fallback over Vera's own list here)
      const shared = ok(typeof store !== "undefined" && typeof store.get === "function" ? store.get(this.sharedKey(cur.id), null) : null);
      if (!shared) return local;
      if (local && this.isVera(local) && !this.isVera(shared)) return local;
      if (!local || local.t !== shared.t) {
        try { localStorage.setItem("dxbi.forYou", JSON.stringify(shared)); } catch (_) { /* full */ }
      }
      return shared;
    },

    ...(typeof __VERA_TARGET__ === "undefined" || __VERA_TARGET__ !== "mobile" ? {
    ensure() {
      const content = document.querySelector('[class*="board-content-"]:not([class*="board-content-container"])');
      const off = !settings.forYou || lite.on || this.isKidsViewer();
      if (off) this.remove();
      if (off || !content || currentRoute() !== "board") return;
      if (typeof veraSearch !== "undefined" && typeof veraSearch.libraryState === "function" &&
          (veraSearch.libraryState() === "theirs" || (typeof veraSearch.libraryOnItsWay === "function" && veraSearch.libraryOnItsWay()))) {
        if (!this._veraLibTimer) { this._veraLibTimer = setTimeout(() => { this._veraLibTimer = 0; scheduleSync(); }, 1500); }
        return this.remove();
      }
      if (this._veraLibTimer) { clearTimeout(this._veraLibTimer); this._veraLibTimer = 0; }
      const seed = this.seed();
      if (!seed) return this.remove();
      const sig = this.sig(viewers.current().id, seed._id);
      const data = this.saved(sig);
      if (!data) {
        if (this.built !== sig) this.remove();
        if (this.loading !== sig) {
          this.loading = sig;
          this.load(seed, sig).catch((err) => log("for you failed", err && err.message));
        }
        return;
      }
      // Vera (RecommendationSpec.lean, dismissed_never_recommended): with the main row's last title dismissed, New for
      // you stays while it has titles; both go only when both are empty
      const hasList = Array.isArray(data.list) && data.list.length > 0;
      const hasFresh = Array.isArray(data.fresh) && data.fresh.length > 0;
      if (!hasList && !hasFresh) return this.remove();
      const bbIds = typeof veraSearch !== "undefined" && typeof veraSearch.activeBillboardIds === "function" ? veraSearch.activeBillboardIds() : null;
      const buildKey = `${bbIds && bbIds.size ? `${sig}|bb:${[...bbIds].sort().join(",")}` : sig}${data.veraHidden ? `|dx:${data.veraHidden}` : ""}`;
      if (this.built !== buildKey || (hasList ? !this.el : !this.freshEl)) {
        const looks = myList.looks();
        if (!looks) return;
        this.remove();
        const demoteBb = (items) => (typeof veraSearch !== "undefined" && typeof veraSearch.demoteCrossRow === "function" && bbIds && bbIds.size
          ? veraSearch.demoteCrossRow(items, bbIds)
          : items);
        if (hasList) {
          this.el = myList.row([`Because you watched ${data.name}`, demoteBb(data.list)], looks);
          this.el.classList.add("dxe-foryou");
          this.el.dataset.veraForYou = "list";
          this.el.querySelector('[class*="see-all-container"]')?.remove();
        }
        this.built = buildKey;
        // Vera: For you's newest titles (patch.mjs section 17c)
        if (this.freshEl) this.freshEl.remove();
        this.freshEl = null;
        if (hasFresh) {
          this.freshEl = myList.row(["New for you", demoteBb(data.fresh)], looks);
          this.freshEl.classList.add("dxe-foryou");
          this.freshEl.dataset.veraForYou = "fresh";
          this.freshEl.querySelector('[class*="see-all-container"]')?.remove();
        }
      }
      const first = this.el || this.freshEl;
      const after = myList.els[myList.els.length - 1] || content.querySelector(':scope > [class*="continue-watching-row"]') || content.querySelector(":scope > .dxe-airing") || content.querySelector(":scope > .dx-hero");
      if (after ? after.nextElementSibling !== first : content.firstElementChild !== first) {
        if (after) after.after(first);
        else content.prepend(first);
      }
      if (this.el && this.freshEl && this.el.nextElementSibling !== this.freshEl) this.el.after(this.freshEl); // Vera (17c)
      if (typeof forYouSignals !== "undefined") forYouSignals.observeRows([this.el, this.freshEl]); // Vera (REV 137)
    },

    remove() {
      if (this.el) this.el.remove();
      if (this.freshEl) this.freshEl.remove(); // Vera (17c)
      this.freshEl = null;
      this.el = null;
      this.built = null;
      if (typeof forYouSignals !== "undefined") forYouSignals.resetSeen(); // Vera (REV 137)
    },
    } : { remove() {} }),
  };
  accountSession.onAccountSwitch("forYou", () => {
    forYou.remove();
    if (forYou._veraLibTimer) { clearTimeout(forYou._veraLibTimer); forYou._veraLibTimer = 0; }
    forYou.built = null;
    forYou.loading = null;
    forYou.run = {};
    forYou.pulledAt.clear(); // (REV 167, account_switch_forgets)
  });
