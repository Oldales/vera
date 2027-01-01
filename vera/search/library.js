// Vera: Library search, marks, watched/dismiss/list mutations, and addon meta/catalog helpers for veraSearch.
// Bound onto veraSearch via `.call(this, ...)` so caches and state on veraSearch stay 100% compatible.

export const veraSearchLibrary = {
  async marks(ids) {
    const active = this.viewerStillActive();
    const state = this.libraryState();
    const want = this.libraryProfile();
    let mixed = false;
    if (want && typeof localStorage !== "undefined") {
      for (const key of ["library_recent", "library"]) {
        try {
          const saved = JSON.parse(localStorage.getItem(key) || "null");
          if (saved?.uid && saved.uid !== want) mixed = true;
        } catch (_) { /* not there */ }
      }
    }
    if (this.libraryOnItsWay()) return { marks: {}, loading: true };
    if (state === "theirs" || mixed) {
      this.librarySync();
      return { marks: {}, loading: true };
    }
    if (state === "empty" && this.librarySync()) return { marks: {}, loading: true };
    const known = await this.libraryFlags();
    const marks = {};
    if (!active()) return { marks };
    for (const id of Array.isArray(ids) ? ids : []) {
      const i = known.get(id);
      marks[id] = { watched: !!i?.watched, inList: !!i && !i.removed && !i.temp };
    }
    return { marks };
  },

  /**
   * Single-call per-viewer personalization overlay for native More Like This (`VeraMoreAnswer.kt`):
   * returns watched marks, active dismissed IDs, and taste/language ID order (matching `vera/reco/more-like.js`)
   * without running More Like This inside the hidden WebView.
   */
  async moreOverlay(type, items) {
    const active = this.viewerStillActive();
    const curV = typeof viewers !== "undefined" && viewers && typeof viewers.current === "function" ? viewers.current() : null;
    const viewer = curV && curV.id ? curV.id : null;
    const kidsAge = typeof restrict !== "undefined" && restrict && typeof restrict.kidsAge === "function" ? Number(restrict.kidsAge()) || 0 : 0;
    const isKids = !!(curV && curV.kids) || kidsAge > 0;
    const list = Array.isArray(items) ? items.filter((x) => x && typeof x.id === "string" && x.id) : [];
    const ids = list.map((x) => x.id);

    let dismissed = null;
    if (isKids) {
      dismissed = [];
    } else if (curV && typeof veraSignals !== "undefined" && veraSignals && typeof veraSignals.activeDismissedIds === "function") {
      try {
        const set = veraSignals.activeDismissedIds(
          curV.id,
          curV.stremioId || null,
          () => (typeof forYou !== "undefined" && forYou && typeof forYou.history === "function" ? forYou.history() : []),
        );
        dismissed = set && set.size ? [...set] : [];
      } catch (_) { dismissed = null; }
    } else {
      dismissed = [];
    }

    let order = null;
    const dismissedSet = dismissed && dismissed.length ? new Set(dismissed) : null;
    const visible = dismissedSet ? list.filter((x) => !dismissedSet.has(x.id)) : list;
    if (curV && !isKids && visible.length > 1
      && typeof veraRecs !== "undefined" && veraRecs && typeof veraRecs.tasteSnapshot === "function"
      && typeof veraTaste !== "undefined" && veraTaste && typeof veraTaste.tasteMultiInterestFit === "function") {
      let taste = null;
      try { taste = veraRecs.tasteSnapshot(); } catch (_) { taste = null; }
      const clusters = taste && Array.isArray(taste.clusters) ? taste.clusters : [];
      const multiLangs = taste && Array.isArray(taste.multiLangs) ? taste.multiLangs : [];
      const langMap = new Map(multiLangs.map((x) => [x.lang, x.share]));
      if (clusters.length || langMap.size) {
        order = visible.map((x, idx) => {
          let mult = 1;
          const hasMeta = Array.isArray(x.g) || typeof x.l === "string";
          if (hasMeta) {
            const g = Array.isArray(x.g) ? x.g : [];
            const l = typeof x.l === "string" ? x.l : "";
            const v = Number(x.v) || 0;
            const n = Number(x.n) || 0;
            const p = Number(x.p) || 0;
            if (clusters.length) {
              const tuple = [0, x.name || "", "", g, x.year ? `${x.year}-01-01` : "", 0, v, n, p, l];
              const mf = veraTaste.tasteMultiInterestFit(tuple, { clusters, type });
              mult *= 0.88 + Math.min(0.28, mf.score * 0.55);
            }
            if (l && langMap.has(l)) mult *= 1 + Math.min(0.12, langMap.get(l) * 0.25);
          }
          const base = Number.isFinite(Number(x.s)) ? Number(x.s) : (visible.length - idx);
          return { id: x.id, s: base * mult, idx };
        }).sort((a, b) => b.s - a.s || a.idx - b.idx).map((e) => e.id);
      }
    }

    const marksRes = ids.length
      ? await veraSearchLibrary.marks.call(this, ids).catch(() => ({ marks: {}, loading: true }))
      : { marks: {} };
    if (!active()) return null;
    const out = {
      viewer,
      marks: marksRes && marksRes.marks ? marksRes.marks : {},
    };
    if (dismissed !== null) out.dismissed = dismissed;
    if (marksRes && marksRes.loading) out.marksLoading = true;
    if (order) out.order = order;
    return out;
  },

  _libWords(s) {
    const str = String(s || "");
    if (!str) return [];
    const hit = this._libWordsCache.get(str);
    if (hit !== undefined) return hit;
    const res = !/[^\x00-\x7F]/.test(str)
      ? str.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().split(" ").filter(Boolean)
      : str.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
          .replace(/[^\p{L}\p{N}]+/gu, " ").trim().split(" ").filter(Boolean);
    if (this._libWordsCache.size >= 2048) {
      const oldest = this._libWordsCache.keys().next().value;
      if (oldest !== undefined) this._libWordsCache.delete(oldest);
    }
    this._libWordsCache.set(str, res);
    return res;
  },

  async library(query, all = false) {
    const want = this._libWords(query);
    if (!want.length && !all) return { query, items: [] };
    const viewer = viewers.current().id;
    const active = this.viewerStillActive();
    const state = this.libraryState();
    if (state === "theirs" || (state === "empty" && (this.libraryOnItsWay() || this.librarySync()))) return { query, items: [], loading: true, viewer };
    const hasWant = want.length > 0;
    const whole = hasWant ? want.join(" ").replace(/^the /, "") : "";
    const time = (v) => (v ? Date.parse(v) || 0 : 0);
    const found = [];
    for (const i of (await this.libraryFlags()).values()) {
      if (i.removed || i.temp || !i._id || !i.type) continue;
      let rank = 0;
      if (hasWant) {
        const has = this._libWords(i.name);
        let ok = true;
        for (let wi = 0; wi < want.length; wi++) {
          const w = want[wi];
          let matched = false;
          for (let hi = 0; hi < has.length; hi++) if (has[hi].startsWith(w)) { matched = true; break; }
          if (!matched) { ok = false; break; }
        }
        if (!ok) continue;
        const name = has.join(" ").replace(/^the /, "");
        const leadOff = has[0] === "the" && want[0] !== "the" ? 1 : 0;
        if (name === whole) rank = 0;
        else {
          let prefix = true;
          for (let k = 0; k < want.length; k++) if (!has[k + leadOff]?.startsWith(want[k])) { prefix = false; break; }
          rank = prefix ? 1 : 2;
        }
      }
      const s = i.ownProgress === false ? {} : i.state || {};
      const last = time(s.lastWatched);
      const place = Number(s.timeOffset) >= 1000 ? Number(s.timeOffset) : 0;
      const started = !i.watched && (place > 0 || Number(s.overallTimeWatched) > 0 || Number(s.timeWatched) > 0);
      const progress = started && Number(s.duration) > 0 ? Math.min(1, Math.max(0, place / Number(s.duration))) : 0;
      const adult = typeof this.isAdultItem === "function" && this.isAdultItem(i);
      if (adult && !this.allowAdult()) continue;
      found.push({ rank, last, item: { id: i._id, type: i.type, name: i.name || "", poster: i.poster || null, shape: i.posterShape || "poster", watched: !!i.watched, inLibrary: true, times: Number(s.timesWatched) || 0, started, progress, last, added: time(i._ctime), ...(adult ? { adult: true } : {}), ...(i.type === "series" && s.video_id ? { savedVideoId: String(s.video_id) } : {}) } });
    }
    found.sort((a, b) => a.rank - b.rank || b.last - a.last || a.item.name.localeCompare(b.item.name));
    const allowBefore = this.allowAdult();
    const candidates = found.map((f) => f.item).filter((t) => allowBefore || !(typeof this.isAdultItem === "function" && this.isAdultItem(t)));
    const items = active() ? await api.phone.veraKeep(candidates) : [];
    const allowAfter = this.allowAdult();
    return { query, items: active() ? items.filter((t) => allowAfter || !(typeof this.isAdultItem === "function" && this.isAdultItem(t))) : [], viewer };
  },

  async watched(item, value, viewer, undo) {
    const deadline = Date.now() + 12000;
    const id = item && (item.id || item._id), type = item && item.type;
    if (!id || !type || viewerLibrary.on() || typeof veraStremio === "undefined") return { direct: false };
    const current = viewers.current();
    if (!viewer || current.id !== viewer) return { direct: false };
    const profile = current.stremioId || null;
    const { getState, dispatch } = core();
    const selected = async () => {
      if (!profile || !getState) return null;
      const ctx = await getState("ctx").catch(() => null);
      const p = ctx && Array.isArray(ctx.userProfiles) ? ctx.userProfiles.find((x) => x && x.selected) : null;
      return p ? p._id : null;
    };
    const send = async (args) => {
      if (viewers.current().id !== viewer || !dispatch) return false;
      if (profile && (await selected()) !== profile) return false;
      if (viewers.current().id !== viewer || Date.now() >= deadline) return false;
      try { await dispatch({ action: "Ctx", args }); return true; } catch (err) { log("watched: " + args.action, err); return false; }
    };
    let kept = viewerLibrary.raw(profile).get(id);
    for (let i = 0; !kept && !value && i < 8; i++) {
      await new Promise((r) => setTimeout(r, 250));
      if (viewers.current().id !== viewer) return { direct: false };
      kept = viewerLibrary.raw(profile).get(id);
    }
    const account = globalThis.veraLog?.account?.() ?? "";
    const logged = (done) => { if (done && viewers.current().id === viewer) globalThis.veraLog?.add("library", value ? "watched" : "unwatched", { title: id, account }); return { direct: done }; };
    if (kept) {
      if (kept.type && kept.type !== type) return { direct: false };
      return logged(await send({ action: "LibraryItemMarkAsWatched", args: { id, is_watched: !!value } }));
    }
    if (!value) return { direct: !undo };
    const meta = await this.metaItem(type, id, deadline);
    if (!meta || meta.id !== id || meta.type !== type) return { direct: false };
    return logged(await send({ action: "MetaItemMarkAsWatched", args: { meta_item: meta, is_watched: true } }));
  },

  async metaAddons() {
    const ctx = await core().getState("ctx").catch(() => null);
    return (ctx && ctx.profile && ctx.profile.addons) || [];
  },

  async metaItem(type, id, deadline, addons = null, still = () => true, good = () => true) {
    const startedOn = this.allowAdult();
    for (const a of addons || (await this.metaAddons())) {
      if (!still()) return null;
      const m = a && a.manifest;
      if (!m || typeof a.transportUrl !== "string") continue;
      const markedSource = this.isAdultItem(m);
      if (markedSource && !(startedOn && this.allowAdult())) continue;
      const serves = typeof addonServes === "function" ? addonServes(m, "meta", type, id) : (() => {
        if (!Array.isArray(m.resources)) return false;
        const r = m.resources.find((x) => (typeof x === "string" ? x : x && x.name) === "meta");
        if (!r) return false;
        const isFull = typeof r === "object";
        const types = isFull ? (Array.isArray(r.types) ? r.types : []) : (Array.isArray(m.types) ? m.types : []);
        if (!types.includes(type)) return false;
        const prefixes = isFull ? r.idPrefixes : m.idPrefixes;
        return !Array.isArray(prefixes) || !prefixes.length || prefixes.some((p) => typeof p === "string" && String(id).startsWith(p));
      })();
      if (!serves) continue;
      const left = deadline - Date.now();
      if (left <= 0) return null;
      try {
        const url = typeof metadataSource !== "undefined" && metadataSource && typeof metadataSource.url === "function"
          ? metadataSource.url(a, "meta", type, id)
          : (() => {
            const u = new URL(a.transportUrl);
            if (!/^https?:$/.test(u.protocol)) return null;
            u.pathname = u.pathname.replace(/\/manifest\.json$/i, "").replace(/\/$/, "")
              + `/meta/${encodeURIComponent(type)}/${encodeURIComponent(id)}.json`;
            u.hash = "";
            return u.href;
          })();
        if (!url) continue;
        const r = await fetch(url, { signal: AbortSignal.timeout(Math.min(8000, left)) });
        const meta = r.ok ? ((await r.json()) || {}).meta : null;
        if (meta?.id !== id || meta.type !== type || !still()) continue;
        const marked = markedSource || this.isAdultItem(meta);
        if (marked && !(startedOn && this.allowAdult())) continue;
        const item = marked ? { ...meta, adult: true } : meta;
        if (good(item)) return item;
      } catch (_) { /* the next addon */ }
    }
    return null;
  },

  // An "airing now" list leaves out what isn't out yet. The same rule as VeraAiringNow.kt (AiringNowSpec.lean)
  airingNow: {
    isRow(id, name) {
      const words = `${id} ${name || ""}`.toLowerCase().replace(/_/g, " ");
      return /\bairing\b/.test(words) && !/upcoming|\bsoon\b|\bnext\b|\bnot\b/.test(words);
    },
    // What the card says counts first: its date can be a stand-in (1 January for "some time in 2027")
    isOut(t, today) {
      const said = String(t.status ?? "").trim().toLowerCase();
      if (["not yet aired", "upcoming", "not yet released", "unreleased", "tba"].includes(said)) return false;
      if (["continuing", "currently airing", "ended", "finished airing", "released", "returning series"].includes(said)) return true;
      const day = /^\d{4}-\d{2}-\d{2}/.exec(String(t.released ?? ""));
      return !day || day[0] <= today;
    },
  },

  async catalogPage(cat, f, page, viewer) {
    if (page > 1 && !cat.paging) return { items: [], more: false };
    const [base, type, id] = cat.key.split("|");
    const u = new URL(base);
    if (!/^https?:$/.test(u.protocol)) throw new Error("Catalog could not be reached");
    u.pathname =
      u.pathname.replace(/\/manifest\.json$/i, "").replace(/\/$/, "") +
      "/catalog/" +
      encodeURIComponent(type) +
      "/" +
      encodeURIComponent(id);
    u.hash = "";
    const policy = typeof this.audienceTag === "function" ? this.audienceTag() : "";
    const key = viewer + ":" + policy + ":" + cat.key + ":" + JSON.stringify(f);
    if (page === 1 || !this.catalogPaging.has(key)) {
      this.catalogPaging.delete(key);
      while (this.catalogPaging.size >= 8) this.catalogPaging.delete(this.catalogPaging.keys().next().value);
      this.catalogPaging.set(key, { at: { 1: 0 }, pages: {}, early: {} });
    }
    const state = this.catalogPaging.get(key);
    if (state.end && page > state.end) return { items: [], more: false };
    const skip = state.at[page] ?? (page - 1) * 100;
    const extras = cat.paging ? ["skip=" + skip] : [];
    // Saved filters and cached catalog options can predate the current Viewer's opt-out.
    const startedOn = typeof this.allowAdult === "function" && this.allowAdult() === true;
    const markedGenre = (g) => this.isAdultItem({ genres: [g] });
    const genre = Object.keys(f.genres).find((k) => f.genres[k] === 1)
      || (cat.needsGenre ? cat.genres.find((g) => startedOn || !markedGenre(g)) : null);
    const markedPage = cat.adult === true || (!!genre && markedGenre(genre));
    if ((!genre && cat.needsGenre) || (markedPage && !startedOn)) return { items: [], more: false };
    if (genre) extras.push("genre=" + encodeURIComponent(genre));
    u.pathname += (extras.length ? "/" + extras.join("&") : "") + ".json";
    let r;
    try {
      r = await fetch(u.toString(), { signal: AbortSignal.timeout(12000) });
    } catch (_) {
      throw new Error("Catalog could not be reached");
    }
    if (!r.ok) throw new Error("Catalog request failed");
    let items = (await r.json()).metas || [];
    if (typeof this.audienceTag === "function" && this.audienceTag() !== policy) return { items: [], more: false };
    const allowAdult = startedOn && this.allowAdult() === true;
    if (markedPage && !allowAdult) return { items: [], more: false };
    if (markedPage) items = items.map((t) => ({ ...t, adult: true }));
    const before = (pages) => new Set(Object.entries(pages).filter(([p]) => Number(p) < page).flatMap(([, ids]) => [...ids]));
    const earlier = before(state.pages), earlyBefore = before(state.early);
    const count = items.length;
    const mine = new Set();
    const today = veraSearchLibrary.airingNow.isRow(id, cat.name) ? new Date().toISOString().slice(0, 10) : null;
    const early = new Set(); // (new ones only: an addon that sends the same page again is at its end)
    items = items.filter((t) => {
      if (!t || !t.id) return false;
      const id = t.type + ":" + t.id;
      if (earlier.has(id) || mine.has(id)) return false;
      if (today && !veraSearchLibrary.airingNow.isOut(t, today)) {
        if (!earlyBefore.has(id)) early.add(id);
        return false;
      }
      mine.add(id);
      if (!allowAdult && typeof this.isAdultItem === "function" && this.isAdultItem(t)) return false;
      return true;
    });
    state.pages[page] = mine;
    state.early[page] = early;
    state.at[page + 1] = skip + count;
    const more = cat.paging && count > 0 && items.length + early.size > 0;
    if (!more) state.end = page;
    return { items, more };
  },

  catalogSides(catalogs, key) {
    const norm = (u) => {
      try {
        const p = new URL(u);
        p.pathname = p.pathname.replace(/\/manifest\.json$/i, "").replace(/\/$/, "");
        p.hash = "";
        return p.href;
      } catch (_) {
        return String(u || "").replace(/\/manifest\.json$/i, "").replace(/\/$/, "");
      }
    };
    const [base, ownType, id] = key.split("|");
    const same = catalogs.filter((c) => {
      const [u, , i] = c.key.split("|");
      return norm(u) === norm(base) && i === id;
    });
    const of = (c) => c.key.split("|")[1];
    const own = same.find((c) => of(c) === ownType) || null;
    const movie = (own && of(own) === "movie" ? own : same.find((c) => of(c) === "movie")) || null;
    const series = (own && of(own) !== "movie" ? own : same.find((c) => of(c) === "series") || same.find((c) => of(c) !== "movie")) || null;
    const types = [...(movie && series ? ["all"] : []), ...(movie ? ["movie"] : []), ...(series ? ["series"] : [])];
    return { movie, series, types };
  },

  async dismiss(id, viewer) {
    if (typeof id !== "string" || !id) throw new Error("Invalid title");
    const account = globalThis.veraLog?.account?.() ?? "";
    const current = viewers.current();
    if (!viewer || current.id !== viewer) return { ok: false };
    const profile = current.stremioId || null;
    const { getState, dispatch } = core();
    if (!dispatch) return { ok: false };
    for (const action of ["RewindLibraryItem", "DismissNotificationItem"]) {
      if (viewers.current().id !== viewer) return { ok: false };
      if (profile) {
        const ctx = getState ? await getState("ctx").catch(() => null) : null;
        const p = ctx && Array.isArray(ctx.userProfiles) ? ctx.userProfiles.find((x) => x && x.selected) : null;
        if (!p || p._id !== profile) return { ok: false };
      }
      if (viewers.current().id !== viewer) return { ok: false };
      await dispatch({ action: "Ctx", args: { action, args: id } });
    }
    if (viewers.current().id === viewer) globalThis.veraLog?.add("library", "dismissed", { title: id, account });
    return { ok: true };
  },

  async list(item, add, viewer = null) {
    if (!item?.id || !["movie", "series"].includes(item.type))
      throw new Error("Invalid title");
    const cur = typeof viewers !== "undefined" && viewers.current ? viewers.current() : null;
    if (viewer && (!cur || cur.id !== viewer)) return { ok: false };
    const profile = (cur && cur.stremioId) || null;
    if (profile && typeof veraStremio !== "undefined" && typeof veraStremio.on === "function" && veraStremio.on()) {
      const ctx = await core().getState("ctx").catch(() => null);
      const activeProfile = Array.isArray(ctx?.userProfiles) ? ctx.userProfiles.find((x) => x && x.selected)?._id : null;
      if (!activeProfile || activeProfile !== profile) return { ok: false };
      const nowCur = typeof viewers !== "undefined" && viewers.current ? viewers.current() : null;
      if (!nowCur || (cur && nowCur.id !== cur.id) || (viewer && nowCur.id !== viewer)) return { ok: false };
      if ((nowCur.stremioId || null) !== profile) return { ok: false };
    }
    await core().dispatch({
      action: "Ctx",
      args: add
        ? { action: "AddToLibrary", args: item }
        : { action: "RemoveFromLibrary", args: item.id },
    });
    return { ok: true };
  },
};
