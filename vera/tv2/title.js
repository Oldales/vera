// Vera TV2: Title pages (Step 4)
// Drawn over Stremio's detail page; playback, Quick Play, and streams go through Stremio's meta_details model.
if (typeof __VERA_TARGET__ === "undefined" || __VERA_TARGET__ === "tv") {
  const veraTv2Title = (() => {
    const T = VERA_TV2;
    const esc = T.esc;
    const HOLD_MS = 600;
    const HEADER_PX = 72;
    const DASH = "–";
    const OVERLAYS = ".dxe-theatre, .dxe-modal, .vera-tv2-who";

    const say = (...a) => { try { if (typeof log === "function") log(...a); } catch (_) {} };
    const route = () => (typeof currentRoute === "function" ? currentRoute() : "");
    const coreApi = () => (typeof core === "function" ? core() : { getState: null, dispatch: null });
    const conf = () => (typeof settings !== "undefined" && settings ? settings : {});
    const reduced = () => (typeof T.isReducedMotion === "function" ? T.isReducedMotion() : false);
    const viewer = () => {
      try { return typeof viewers !== "undefined" && viewers.current ? viewers.current() : null; } catch (_) { return null; }
    };
    function goBack() {
      if (typeof window !== "undefined" && window.__dxbiTv?.goBack) window.__dxbiTv.goBack();
      else if (typeof history !== "undefined") history.back();
    }

    const go = (path) => {
      if (typeof navigate === "function") navigate(path);
      else location.hash = "#" + String(path).replace(/^#/, "");
    };
    const overlayOpen = () => typeof document !== "undefined" && typeof document.querySelector === "function" && !!document.querySelector(OVERLAYS);

    function cssUrl(u) {
      const s = String(u == null ? "" : u).trim();
      if (!s || /[\u0000-\u001f\u007f]/.test(s)) return "";
      if (!/^https?:\/\//i.test(s) && !/^\/(?!\/)/.test(s) && !/^\.{1,2}\//.test(s)) return "";
      return s.replace(/['"()\\\s]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0"));
    }

    // Under 0.01% is Stremio's 1 ms "up next" place, not a start (REV 140)
    function episodeProgress(w, saved, r, v) {
      return saved ? r.progress : !w && Number(v.progress) >= 0.01 && Number(v.progress) < 90 ? Number(v.progress) / 100 : 0;
    }

    const {
      runtimeText, leftText, initials, epLabel, ytThumb, isTt, readyMeta,
      videosOf, seasonsOf, episodesOf, isOut, resumeOf, resumeLabel,
      collectionSubtitle, localTodayIso, buildModel,
    } = createTitleModel(T);

    const markup = T._parts.createTitleMarkup({
      T, esc, cssUrl, viewer, runtimeText, leftText, initials, ytThumb, isTt,
      episodesOf, isOut, resumeLabel, collectionSubtitle, localTodayIso, episodeProgress,
    });
    const { TOP_ACTS, SECTION_ORDER, sections, backdrop, html, rowsOf, row, moreItems, episodeHoldItems } = markup;

    const windows = T._parts.createTitleWindows({
      T, esc, DASH, say, conf, coreApi, viewer, go, epLabel, markup,
    });

    const titleMod = {
      root: null,
      key: "",
      type: "",
      id: "",
      snap: null,
      adultOn: false,
      extra: {},
      overrides: {},
      model: null,
      ui: { row: "top", col: 0, season: null, failed: false },
      shown: null,
      timers: new Set(),
      tickTimer: null,
      holdTimer: null,
      okDown: false,
      okHeld: false,
      navSolid: [],
      token: 0,

      buildModel, html, sections, rowsOf, resumeOf, resumeLabel, moreItems, episodeHoldItems, episodesOf, seasonsOf, runtimeText, leftText, collectionSubtitle,
      ...windows,

      parse(hash = location.hash) {
        const parts = String(hash || "").replace(/^#\/?/, "").split("?")[0].split("/");
        if (parts[0] !== "detail" || !parts[1] || !parts[2]) return null;
        const type = decodeURIComponent(parts[1]), id = decodeURIComponent(parts[2]);
        if (type !== "movie" && type !== "series") return null;
        return { type, id, videoId: parts[3] ? decodeURIComponent(parts[3]) : null };
      },

      ensure() {
        const curRoute = route();
        const want = T.on() && curRoute === "detail" ? this.parse() : null;
        if (this.pendingStreams) {
          const curSig = typeof T.viewerSig === "function" ? T.viewerSig() : "";
          const sameViewer = !this.pendingStreams.viewerSig || !curSig || this.pendingStreams.viewerSig === curSig;
          const sameTarget = want && `${want.type}:${want.id}` === this.pendingStreams.key;
          if (!sameViewer || (curRoute !== "player" && !sameTarget)) this.pendingStreams = null;
        }
        if (!want) { if (this.root || this.key) this.teardown(); return; }
        const key = `${want.type}:${want.id}`;
        const curSig = typeof T.viewerSig === "function" ? T.viewerSig() : "";
        if (this.key === key && this.root && this.root.isConnected && (!curSig || this.viewerSig === curSig)) {
          if (this.adultOn === T.adultOn()) return;
          if (!T.adultOn()) T.closeAllModals();
        }
        if (this.root || this.key) this.teardown();
        this.mount(want);
      },

      onHash() { this.later(() => this.ensure(), 0); },

      load(snap, extra) {
        if (snap) {
          this.snap = snap;
          this.type = snap.type;
          this.id = snap.id;
          if (!this.key) this.key = `${snap.type}:${snap.id}`;
        }
        if (extra) this.extra = { ...this.extra, ...extra };
        this.rebuild();
        return this.model;
      },

      // Keep the overlay mounted over Stremio, with Back available. A late mark
      // invalidates all earlier extras for this title, even if another source disagrees.
      blockTitle() {
        this.ui.blocked = true;
        this.shown = null;
        this.ui.row = "top";
        this.ui.col = 0;
        this.pendingStreams = this.heldPerson = this.model = this.snap = null;
        this.extra = {};
        T.closeAllModals();
        this.paint();
      },

      rebuild() {
        if (this.ui.blocked || (!T.adultOn() && [this.snap && this.snap.meta, this.extra.info, this.extra.tmdb,
          this.extra.catalog, this.extra.more].some(veraAdultTitleMarked))) return this.blockTitle();
        if (!this.snap || !this.snap.meta) { this.model = null; this.paint(); return; }
        const now = Date.now();
        const live = {};
        for (const [k, v] of Object.entries(this.overrides)) {
          if (k === "episodes") {
            const eps = {};
            for (const [id, e] of Object.entries(v)) if (now - e.at < 8000) eps[id] = e.value;
            if (Object.keys(eps).length) live.episodes = eps;
          } else if (v && now - v.at < 8000) live[k] = v.value;
        }
        this.model = buildModel(this.snap, this.extra, live);
        if (this.ui.season == null && this.model.series) {
          const r = this.model.resume;
          this.ui.season = r && r.video && this.model.seasons.includes(Number(r.video.season)) ? Number(r.video.season) : this.model.seasons[0] ?? null;
        }
        this.clampFocus();
        this.paint();
        if (this.pendingStreams && this.model) {
          const pend = this.pendingStreams;
          const curSig = typeof T.viewerSig === "function" ? T.viewerSig() : "";
          const sameViewer = !pend.viewerSig || !curSig || pend.viewerSig === curSig;
          this.pendingStreams = null;
          if (sameViewer && pend.key === this.key) this.streamsWindow(pend.target, this.elFor("top", 0));
        }
      },

      mount(want) {
        this.key = `${want.type}:${want.id}`;
        this.adultOn = T.adultOn();
        this.viewerSig = typeof T.viewerSig === "function" ? T.viewerSig() : "";
        this.type = want.type;
        this.id = want.id;
        this.snap = null;
        this.extra = {};
        this.overrides = {};
        this.model = null;
        this.shown = null;
        this.ui = { row: "top", col: 0, season: null, failed: false, focused: false };
        this.sig = "";
        this._tickInFlight = false;
        this._tickPending = false;
        this._tickThrottle = null;
        this._lastTickAt = 0;
        this._rebuildQueued = false;
        this.token++;
        if (typeof document === "undefined") return;
        const root = document.createElement("div");
        root.className = "vera-tv2-title";
        root.setAttribute("role", "region");
        root.setAttribute("aria-label", "Title");
        document.body.appendChild(root);
        this.root = root;
        document.documentElement.classList.add("vera-tv2-title-on");
        root.addEventListener("click", this.onClick);
        window.addEventListener("keydown", this._keyDown, true);
        window.addEventListener("keyup", this._keyUp, true);
        window.addEventListener("popstate", this.onPop);
        if (typeof window !== "undefined" && typeof window.__veraOnCoreEvent === "function") {
          const tok = this.token;
          this._unsubCore = window.__veraOnCoreEvent((ev) => {
            if (tok !== this.token || !ev) return;
            if (ev.name === "NewState" && Array.isArray(ev.args) && ev.args.includes("meta_details")) {
              if (!this.snap) { this.tick(); return; }
              const elapsed = Date.now() - this._lastTickAt;
              if (elapsed >= 300) {
                this.tick();
              } else if (!this._tickThrottle) {
                this._tickThrottle = setTimeout(() => {
                  this._tickThrottle = null;
                  if (tok === this.token) this.tick();
                }, 300 - elapsed);
              }
            }
          });
        }
        this.paint();
        this.tick();
      },

      teardown() {
        this.token++;
        this.viewerSig = "";
        this._tickInFlight = false;
        this._tickPending = false;
        clearTimeout(this._tickThrottle);
        this._tickThrottle = null;
        this._rebuildQueued = false;
        if (typeof this._unsubCore === "function") {
          try { this._unsubCore(); } catch (_) {}
          this._unsubCore = null;
        }
        for (const t of this.timers) clearTimeout(t);
        this.timers.clear();
        clearTimeout(this.tickTimer);
        clearTimeout(this.holdTimer);
        this.tickTimer = this.holdTimer = null;
        this.okDown = this.okHeld = false;
        if (typeof window !== "undefined" && window.removeEventListener) {
          window.removeEventListener("keydown", this._keyDown, true);
          window.removeEventListener("keyup", this._keyUp, true);
          window.removeEventListener("popstate", this.onPop);
        }
        this.setSolid(false);
        if (this.root) {
          this.root.removeEventListener("click", this.onClick);
          this.root.remove();
        }
        if (typeof document !== "undefined" && document.documentElement) document.documentElement.classList.remove("vera-tv2-title-on");
        this.root = null;
        this.key = "";
        this.type = "";
        this.id = "";
        this.snap = null;
        this.model = null;
        this.shown = null;
      },

      later(fn, ms) {
        const t = setTimeout(() => { this.timers.delete(t); fn(); }, ms);
        this.timers.add(t);
        return t;
      },

      async read() {
        const { getState } = coreApi();
        if (!getState) return null;
        const state = await getState("meta_details").catch(() => null);
        const path = state && state.selected && state.selected.metaPath;
        if (!path || path.id !== this.id || path.type !== this.type) return null;
        return state;
      },

      scheduleRebuild() {
        if (this._rebuildQueued) return;
        this._rebuildQueued = true;
        const tok = this.token;
        Promise.resolve().then(() => {
          if (tok !== this.token) return;
          this._rebuildQueued = false;
          this.rebuild();
        });
      },

      tick() {
        if (!this.root || this.ui.blocked) return;
        if (this.adultOn !== T.adultOn()) return this.ensure();
        if (this._tickInFlight) { this._tickPending = true; return; }
        clearTimeout(this.tickTimer);
        clearTimeout(this._tickThrottle);
        this._tickThrottle = null;
        this._lastTickAt = Date.now();
        this._tickInFlight = true;
        this._tickPending = false;
        const token = this.token;
        this.read().then((state) => {
          if (token !== this.token) return;
          const content = state && state.metaItem && state.metaItem.content;
          if (content && content.type === "Err") this.ui.failed = true;
          const meta = readyMeta(state);
          if (meta) {
            if (!T.adultOn() && veraAdultTitleMarked(meta)) return this.blockTitle();
            const sig = this.signature(meta, state.libraryItem);
            const first = !this.snap;
            if (sig !== this.sig || first) {
              this.sig = sig;
              this.snap = { type: this.type, id: this.id, meta, lib: state.libraryItem || null };
              this.rebuild();
            }
            if (first && !this.ui.blocked) this.fetchExtras(meta);
          } else if (this.ui.failed) this.paint();
        }).catch((err) => say("tv2 title read", err && err.message)).finally(() => {
          if (token !== this.token) return;
          this._tickInFlight = false;
          if (this.ui.blocked) return;
          if (this._tickPending) {
            this._tickPending = false;
            this.tick();
          } else {
            this.tickTimer = setTimeout(() => this.tick(), this.snap ? 3000 : 600);
          }
        });
      },

      signature(meta, lib) {
        const st = (lib && lib.state) || {};
        const vids = videosOf(meta);
        let s = `${meta.id || ""}\x1f${meta.name || ""}\x1f${meta.logo || ""}\x1f${meta.background || ""}\x1f${vids.length}\x1f${new Date().toISOString().slice(0, 10)}`;
        if (lib) s += `\x1f${lib.removed ? 1 : 0},${lib.temp ? 1 : 0},${st.video_id || ""},${st.timeOffset || 0},${st.duration || 0},${st.timesWatched || 0},${st.flaggedWatched || 0},${st.watched || ""}`;
        for (let i = 0; i < vids.length; i++) {
          const v = vids[i];
          s += `|${v && v.watched ? 1 : 0}${v && v.upcoming ? 1 : 0},${Math.ceil(Number(v && v.progress) || 0)}`;
        }
        return s;
      },

      fetchExtras(meta) {
        const token = this.token, type = this.type, id = this.id;
        const current = () => token === this.token && !this.ui.blocked && this.adultOn === T.adultOn();
        const put = (k) => (v) => {
          if (!current() || !v) return;
          if (!T.adultOn() && veraAdultTitleMarked(v)) return this.blockTitle();
          this.extra[k] = v;
          this.scheduleRebuild();
        };
        const soft = (p) => Promise.resolve(p).catch(() => null);
        this.extra.reviewsOff = conf().reviews === false;
        const info = typeof getInfo === "function" ? soft(getInfo(type, id)) : Promise.resolve(null);
        info.then(put("info"));
        if (typeof reviews !== "undefined" && reviews && typeof reviews.load === "function" && conf().reviews !== false) {
          soft(reviews.load({ type, id, key: `${type}:${id}` })).then((d) => put("scores")(d && d.scores));
        }
        const imdbId = () => (isTt(id) ? Promise.resolve(id) : info.then((i) => (i && isTt(i.imdbId) ? i.imdbId : isTt(meta.imdb_id) ? meta.imdb_id : null)));
        const hasTmdb = !!(typeof veraSearch !== "undefined" && veraSearch && (typeof apiKey === "function" ? apiKey("tmdbKey") : (conf().tmdbKey || "").trim()));
        const hasCatalog = typeof veraCatalog !== "undefined" && veraCatalog && typeof veraCatalog.fetchTitleIntel === "function";
        if (hasTmdb || hasCatalog) {
          this.extrasDone = imdbId().then((tt) => {
            if (!tt || !current()) return null;
            const media = type === "movie" ? "movie" : "tv";
            const catPromise = hasCatalog
              ? soft(veraCatalog.fetchTitleIntel(media, tt, { timeoutMs: 2200 }).then((c) => (c && (!c.media || c.media === media) ? c : null)))
              : Promise.resolve(null);
            const catDone = hasCatalog ? catPromise.then(put("catalog")) : Promise.resolve(null);
            const more = typeof veraSearch !== "undefined" && veraSearch && typeof veraSearch.more === "function"
              ? soft(veraSearch.more(type, tt)).then(put("more"))
              : null;
            if (!hasTmdb) return Promise.all([catDone, more]);
            const append = type === "movie" ? "credits,release_dates" : "credits,content_ratings";
            const details = (async () => {
              let timer;
              const catQuick = hasCatalog
                ? await Promise.race([
                    catPromise,
                    new Promise((r) => { timer = setTimeout(() => r(null), 350); }),
                  ]).finally(() => clearTimeout(timer))
                : null;
              const catTmdbId = Number(catQuick && catQuick.tmdbId) > 0 ? Number(catQuick.tmdbId) : 0;
              if (catTmdbId) {
                let notFound = false;
                const direct = await Promise.resolve(veraSearch.get(`${media}/${catTmdbId}`, { append_to_response: append }))
                  .catch((err) => { if (/\(404\)/.test(String((err && err.message) || ""))) notFound = true; return null; });
                if (direct) return direct;
                if (!notFound) return null;
              }
              const found = await soft(veraSearch.tmdbFind(tt));
              const hit = ((type === "movie" ? found && found.movie_results : found && found.tv_results) || [])[0];
              if (!current() || !hit || !hit.id || Number(hit.id) === catTmdbId) return null;
              if (!T.adultOn() && veraAdultTitleMarked(hit)) return hit;
              return soft(veraSearch.get(`${media}/${hit.id}`, { append_to_response: append }));
            })().then(put("tmdb"));
            return Promise.all([catDone, details, more]);
          }).catch(() => null);
        } else this.extrasDone = info;
      },

      paint() {
        if (!this.root) return;
        const ui = this.ui;
        const next = { bg: backdrop(this.model), ...sections(this.model, ui) };
        const keys = SECTION_ORDER.filter((k) => next[k]);
        const shown = this.shown;
        const hadCol = !!(shown && shown.parts && shown.parts.col);
        if (!shown || shown.order !== keys.join(",")) {
          const scroller = this.root.querySelector(".vt-scroll");
          const top = scroller ? scroller.scrollTop : 0;
          const trackLefts = new Map();
          this.root.querySelectorAll("[data-sec]").forEach((sec) => {
            const tr = sec.querySelector(".vt-track");
            if (tr && tr.scrollLeft > 0) trackLefts.set(sec.getAttribute("data-sec"), tr.scrollLeft);
          });
          this.root.innerHTML = html(this.model, ui);
          const sc = this.root.querySelector(".vt-scroll");
          if (sc) sc.scrollTop = top;
          for (const [secId, left] of trackLefts) {
            const tr = this.root.querySelector(`[data-sec="${secId}"] .vt-track`);
            if (tr) tr.scrollLeft = left;
          }
        } else {
          for (const k of ["bg", ...keys]) {
            if (shown.parts[k] === next[k]) continue;
            const el = this.root.querySelector(`[data-sec="${k}"]`);
            if (!el) continue;
            const track = el.querySelector(".vt-track");
            const left = track ? track.scrollLeft : 0;
            el.outerHTML = next[k];
            const nt = this.root.querySelector(`[data-sec="${k}"] .vt-track`);
            if (nt) nt.scrollLeft = left;
          }
        }
        this.shown = { order: keys.join(","), parts: next };
        if (!hadCol && next.col && this.ui.row !== "col") {
          const colTrack = this.root.querySelector('[data-sec="col"] .vt-track');
          const curCard = colTrack && colTrack.querySelector(".vt-col.cur");
          if (colTrack && curCard && colTrack.firstElementChild) {
            const max = Math.max(0, colTrack.scrollWidth - colTrack.clientWidth);
            const target = Math.max(0, Math.min(max, curCard.offsetLeft - colTrack.firstElementChild.offsetLeft - 190));
            if (target > 0) colTrack.scrollLeft = target;
          }
        }
        this.root.classList.toggle("loading", !this.model);
        this.root.classList.toggle("series", !!(this.model && this.model.series));
        if (this.model && !ui.focused && !document.querySelector(".vera-tv2-signedout")) {
          ui.focused = true;
          this.applyFocus(false);
        } else if (this.model) this.applyFocus(false, true);
      },

      rows() { return rowsOf(this.model, this.ui); },
      clampFocus() {
        const rows = this.rows();
        let r = rows.find((x) => x.id === this.ui.row);
        if (!r) { this.ui.row = "top"; r = rows[0]; }
        this.ui.col = Math.max(0, Math.min(r.n - 1, this.ui.col));
      },
      elFor(rowId = this.ui.row, col = this.ui.col) {
        return this.root ? this.root.querySelector(`[data-k="${rowId}:${col}"]`) : null;
      },
      setSolid(on) {
        if (typeof document === "undefined") return;
        if (on) {
          const navs = [...document.querySelectorAll('#app nav[class*="horizontal-nav-bar"]')];
          for (const n of navs) n.classList.add("solid", "vera-tv2-solid");
          this.navSolid = navs;
        } else {
          for (const n of this.navSolid) n.classList.remove("solid", "vera-tv2-solid");
          this.navSolid = [];
        }
      },

      applyFocus(animate = true, quiet = false) {
        const shelves = this.ui.row !== "top";
        if (this.root) this.root.classList.toggle("shelves", shelves);
        this.setSolid(shelves);
        const el = this.elFor();
        if (!el) return;
        if (quiet && typeof document !== "undefined" && document.activeElement === el) return;
        if (quiet && typeof document !== "undefined" && document.activeElement && document.activeElement !== document.body && !this.root.contains(document.activeElement)) return;
        this.root.querySelectorAll(".vt-f.on").forEach((n) => { if (n !== el) n.classList.remove("on"); });
        el.classList.add("on");
        try { el.focus({ preventScroll: true }); } catch (_) { try { el.focus(); } catch (__) {} }
        if (quiet) return;
        const behavior = animate && !reduced() ? "smooth" : "auto";
        const scroller = this.root.querySelector(".vt-scroll");
        const sec = el.closest("[data-sec]");
        if (scroller && sec) {
          const top = shelves ? Math.max(0, sec.offsetTop - HEADER_PX) : 0;
          if (Math.abs(scroller.scrollTop - top) > 1) scroller.scrollTo({ top, behavior });
        }
        const track = el.closest(".vt-track");
        if (track && track.firstElementChild) {
          const max = Math.max(0, track.scrollWidth - track.clientWidth);
          const left = Math.max(0, Math.min(max, el.offsetLeft - track.firstElementChild.offsetLeft));
          if (Math.abs(track.scrollLeft - left) > 1) track.scrollTo({ left, behavior });
        }
      },

      move(dir) {
        if (!this.model) return false;
        const rows = this.rows();
        const at = rows.findIndex((r) => r.id === this.ui.row);
        const cur = rows[at];
        if (dir === "left" || dir === "right") {
          const col = this.ui.col + (dir === "right" ? 1 : -1);
          if (col < 0 || col >= cur.n) return true;
          this.ui.col = col;
          this.applyFocus();
          return true;
        }
        const to = at + (dir === "down" ? 1 : -1);
        if (to < 0) return this.toHeader();
        if (to >= rows.length) return true;
        const next = rows[to];
        const start = next.id === "seasons"
          ? Math.max(0, this.model.seasons.indexOf(this.ui.season))
          : next.id === "col" && this.model.collection && Array.isArray(this.model.collection.items)
            ? Math.max(0, this.model.collection.items.findIndex((x) => x && x.current))
            : 0;
        const col = T.rowMemory.enter(`title:${next.id}`, start);
        T.rowMemory.leave(`title:${cur.id}`, this.ui.col);
        this.ui.row = next.id;
        this.ui.col = Math.max(0, Math.min(next.n - 1, col));
        this.applyFocus();
        return true;
      },

      toHeader() {
        if (typeof document === "undefined") return true;
        const vtNav = this.root && this.root.querySelector && this.root.querySelector('.vt-nav [data-nav="home"]');
        if (vtNav) {
          T.rowMemory.leave("title:top", this.ui.col);
          try { vtNav.focus({ preventScroll: true }); } catch (_) { vtNav.focus(); }
          return true;
        }
        const nav = [...document.querySelectorAll('#app nav[class*="horizontal-nav-bar"]')].find((n) => n.offsetParent !== null);
        const target = nav && (nav.querySelector('a[href][class*="selected"], .vera-tv2-search, a[href], [tabindex="0"], button'));
        if (target) {
          T.rowMemory.leave("title:top", this.ui.col);
          try { target.focus({ preventScroll: true }); } catch (_) { target.focus(); }
        }
        return true;
      },

      navAction(which, anchor) {
        if (which === "home") { go("/"); return true; }
        if (which === "search") { go("/search"); return true; }
        if (which === "discover") { go("/discover"); return true; }
        if (which === "library") { go("/library"); return true; }
        if (which === "profiles") {
          const whoMod = T.get("who");
          if (whoMod && typeof whoMod.open === "function") whoMod.open();
          else if (typeof whoIsWatching !== "undefined" && whoIsWatching && typeof whoIsWatching.open === "function") whoIsWatching.open();
          return true;
        }
        if (which === "avatar") {
          const v = viewer();
          const name = (v && v.name) || "Account";
          const hasParty = typeof settings === "undefined" || settings.watchParty !== false;
          const hasStats = typeof settings === "undefined" || settings.watchStats !== false;
          const inner = `<h2>${esc(name)}</h2>
            ${hasParty ? row("nav-party", "Watch party") : ""}
            ${hasStats ? row("nav-stats", "Your stats") : ""}
            ${row("nav-share", "Share your setup")}
            ${row("nav-addons", "Addons")}
            ${row("nav-settings", "Settings")}
            ${row("nav-updates", "Check for updates")}
            ${row("nav-report", "Report a problem")}
            ${row("nav-signout", "Sign out")}`;
          this.window(anchor, inner, "vt-more", "pop");
          return true;
        }
        return false;
      },

      onBack() {
        if (overlayOpen() || !this.root || !this.model) return false;
        this.back();
        return true;
      },

      back() {
        const active = typeof document !== "undefined" ? document.activeElement : null;
        if (active && active.closest && active.closest(".vt-nav") && this.elFor("top", 0)) {
          this.ui.row = "top";
          this.ui.col = 0;
          this.applyFocus();
          return "top";
        }
        if (this.ui.row !== "top") {
          T.rowMemory.leave(`title:${this.ui.row}`, this.ui.col);
          this.ui.row = "top";
          this.ui.col = 0;
          this.applyFocus();
          return "top";
        }
        goBack();
        return "page";
      },

      ok() {
        if (!this.model) return false;
        const { row: r, col } = this.ui;
        const anchor = this.elFor();
        if (r === "top") return this.topAction(TOP_ACTS[col], anchor);
        if (r === "seasons") return this.selectSeason(this.model.seasons[col]);
        if (r === "eps") return this.play(episodesOf(this.model.raw.meta, this.ui.season)[col], anchor);
        if (r === "brands") return this.openBrand(this.model.brands[col]);
        if (r === "cast") return this.castWindow(this.model.people[col], anchor);
        if (r === "vids") return this.playVideo(this.model.videos[col]);
        if (r === "col") {
          const item = this.model.collection && this.model.collection.items[col];
          return item && !item.current ? this.openTitle(item) : false;
        }
        if (r === "mlt") return this.openTitle(this.model.like[col]);
        return false;
      },

      hold() {
        if (!this.model) return false;
        const { row: r, col } = this.ui;
        const anchor = this.elFor();
        if (r === "eps") return this.episodeMenu(episodesOf(this.model.raw.meta, this.ui.season)[col], anchor);
        if (r === "col") {
          const item = this.model.collection && this.model.collection.items[col];
          return item && !item.current ? this.likeMenu(item, anchor) : false;
        }
        if (r === "mlt") return this.likeMenu(this.model.like[col], anchor);
        return this.ok();
      },

      press(name) {
        if (name === "back") { this.back(); return true; }
        if (name === "ok") return this.ok();
        if (name === "hold") return this.hold();
        return this.move(name);
      },

      _keyDown: (e) => titleMod.keyDown(e),
      _keyUp: (e) => titleMod.keyUp(e),
      onPop: () => titleMod.later(() => titleMod.ensure(), 0),
      onClick: (e) => titleMod.click(e),

      keyDown(e) {
        if (!this.root) return;
        const isOk = e.key === "Enter" || e.keyCode === 23 || e.key === " ";
        const stop = () => { e.preventDefault(); e.stopImmediatePropagation(); };
        if (isOk && this.okHeld) { stop(); return; }
        if (T.hasModal() || route() !== "detail" || overlayOpen()) return;
        const active = typeof document !== "undefined" ? document.activeElement : null;
        const isBack = e.key === "Escape" || e.key === "GoBack" || e.key === "BrowserBack" || e.keyCode === 4 || e.key === "Backspace";
        const inVtNav = active && active.closest && active.closest(".vt-nav");
        if (inVtNav) {
          const items = [...inVtNav.querySelectorAll("[data-nav]")];
          const idx = items.indexOf(active);
          if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
            stop();
            const next = items[Math.max(0, Math.min(items.length - 1, idx + (e.key === "ArrowRight" ? 1 : -1)))];
            if (next) try { next.focus({ preventScroll: true }); } catch (_) { next.focus(); }
            return;
          }
          if (isBack) { stop(); this.back(); return; }
          if (e.key === "ArrowDown") {
            stop();
            this.ui.row = "top";
            this.ui.col = T.rowMemory.enter("title:top", 0);
            this.applyFocus();
            return;
          }
          if (e.key === "ArrowUp") { stop(); return; }
          if (isOk) { stop(); if (!e.repeat) this.navAction(active.dataset.nav, active); return; }
        }
        const inNav = active && active.closest && active.closest('#app nav[class*="horizontal-nav-bar"]');
        if (inNav) {
          if (e.key === "ArrowDown" && this.elFor("top", 0)) { stop(); this.ui.row = "top"; this.ui.col = T.rowMemory.enter("title:top", 0); this.applyFocus(); }
          return;
        }
        const dir = { ArrowLeft: "left", ArrowRight: "right", ArrowUp: "up", ArrowDown: "down" }[e.key];
        if (dir && T.focusLost()) { // (back to the selection, or to the header while the title loads)
          if (this.model) this.applyFocus(); else this.toHeader();
          if (!T.focusLost()) stop();
          return;
        }
        if (dir) { stop(); this.press(dir); return; }
        if (isBack) { stop(); this.press("back"); return; }
        if (e.key === "ContextMenu" || e.key === "Menu" || (e.key === "m" && !e.ctrlKey && !e.metaKey && !e.altKey)) {
          stop();
          this.press("hold");
          return;
        }
        if (isOk) {
          stop();
          if (e.repeat || this.okDown) return;
          this.okDown = true;
          clearTimeout(this.holdTimer);
          this.holdTimer = setTimeout(() => {
            this.holdTimer = null;
            this.okHeld = true;
            this.press("hold");
          }, HOLD_MS);
        }
      },

      keyUp(e) {
        if (!this.root) return;
        const isOk = e.key === "Enter" || e.keyCode === 23 || e.key === " ";
        if (!isOk || !this.okDown) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        const pending = !!this.holdTimer;
        clearTimeout(this.holdTimer);
        this.holdTimer = null;
        this.okDown = false;
        this.okHeld = false;
        if (pending) this.press("ok");
      },

      click(e) {
        const navBtn = e.target && e.target.closest && e.target.closest("[data-nav]");
        if (navBtn && this.root.contains(navBtn)) { this.navAction(navBtn.dataset.nav, navBtn); return; }
        const el = e.target && e.target.closest && e.target.closest("[data-k]");
        if (!el || !this.root.contains(el)) return;
        const [r, c] = el.dataset.k.split(":");
        this.ui.row = r;
        this.ui.col = Number(c) || 0;
        this.applyFocus();
        this.ok();
      },

      topAction(act, anchor) {
        if (act === "play") {
          if (!this.model || !this.model.coming) return this.play(null, anchor);
          T.toast("Not out yet. Anything found already is under Streams.");
          return true;
        }
        if (act === "mylist") return this.toggleList();
        if (act === "streams") return this.streamsWindow(this.model.series ? this.model.resume.video : null, anchor);
        if (act === "watched") return this.toggleWatched();
        if (act === "trailer") return this.trailer();
        if (act === "more") return this.moreMenu(anchor);
        return false;
      },

      selectSeason(n) {
        if (n == null) return false;
        this.ui.season = n;
        if (this.root) this.root.querySelectorAll(".vt-season").forEach((s) => s.classList.toggle("sel", Number(s.dataset.season) === n));
        this.paint();
        return true;
      },

      videoPath(videoId) {
        return `/detail/${encodeURIComponent(this.type)}/${encodeURIComponent(this.id)}/${encodeURIComponent(videoId)}`;
      },

      selectVideo(videoId) {
        const hash = "#" + this.videoPath(videoId);
        if (typeof location === "undefined" || location.hash === hash) return;
        history.replaceState(history.state, "", hash);
        if (typeof PopStateEvent === "function") window.dispatchEvent(new PopStateEvent("popstate", { state: history.state }));
      },

      play(video, anchor) {
        const m = this.model;
        if (!m) return false;
        const target = video || (m.series ? m.resume.video : null);
        if (m.series && !target) { T.toast("No episodes to play yet"); return true; }
        const videoId = target ? target.id : m.id;
        if (typeof quickPlay === "undefined" || !quickPlay || !quickPlay.on) return this.streamsWindow(target, anchor);
        const hash = "#" + this.videoPath(videoId);
        const playViewerSig = typeof T.viewerSig === "function" ? T.viewerSig() : "";
        if (typeof T.showFinding === "function") {
          T.showFinding({
            title: m.name,
            subtitle: target && m.series ? epLabel(target) : "",
            backdrop: m.background || m.poster || "",
            logo: m.logo || "",
            status: "Finding streams…",
            allowChoose: true,
            onChoose: () => {
              if (typeof quickPlay !== "undefined" && quickPlay && typeof quickPlay.veraCancel === "function") quickPlay.veraCancel();
              if (typeof window !== "undefined" && window.__dxbiTv && typeof window.__dxbiTv.cancelHandoff === "function") window.__dxbiTv.cancelHandoff();
              const curSig = typeof T.viewerSig === "function" ? T.viewerSig() : "";
              if (playViewerSig && curSig && curSig !== playViewerSig) {
                this.pendingStreams = null;
                if (route() === "player") goBack();
                return;
              }
              if (this.model && route() !== "player") {
                this.streamsWindow(target, this.elFor("top", 0) || anchor);
              } else {
                this.pendingStreams = { key: `${m.type}:${m.id}`, target, viewerSig: playViewerSig };
                if (route() === "player") goBack();
              }
            },
            onCancel: () => {
              if (typeof quickPlay !== "undefined" && quickPlay && typeof quickPlay.veraCancel === "function") quickPlay.veraCancel();
              if (typeof window !== "undefined" && window.__dxbiTv && typeof window.__dxbiTv.cancelHandoff === "function") window.__dxbiTv.cancelHandoff();
              if (route() === "player") goBack();
            },
          });
        } else {
          T.toast(`Starting ${m.name}${target && m.series ? " " + epLabel(target) : ""}…`);
        }
        quickPlay.intent = { at: Date.now(), idx: typeof quickPlay.veraIdx === "function" ? quickPlay.veraIdx() : null, hash };
        this.selectVideo(videoId);
        try { quickPlay.ensure(); } catch (err) { say("tv2 play", err && err.message); }
        return true;
      },

      async toggleList() {
        const token = this.token;
        const m = this.model;
        const add = !m.inList;
        this.overrides.inList = { value: add, at: Date.now() };
        this.rebuild();
        T.toast(add ? `${m.name} is in My List` : `${m.name} is out of My List`);
        const item = { id: m.id, type: m.type, name: m.name, poster: m.poster || null, posterShape: "poster" };
        let ok = true;
        try {
          if (typeof veraSearch !== "undefined" && veraSearch && typeof veraSearch.list === "function") {
            const cur = viewer();
            const r = await veraSearch.list(item, add, cur ? cur.id : null);
            ok = !(r && r.ok === false);
          } else {
            const { dispatch } = coreApi();
            if (!dispatch) ok = false;
            else await dispatch({ action: "Ctx", args: add ? { action: "AddToLibrary", args: item } : { action: "RemoveFromLibrary", args: m.id } });
          }
        } catch (err) { ok = false; say("tv2 my list", err && err.message); }
        if (token !== this.token) { // (another page by now: its own list state isn't this one's)
          if (!ok) T.toast(`${m.name} couldn't be ${add ? "added to" : "removed from"} My List. Try again.`);
          return true;
        }
        if (!ok) {
          delete this.overrides.inList;
          this.rebuild();
          T.toast("My List couldn't be changed. Try again.");
        }
        this.later(() => this.tick(), 900);
        return true;
      },

      async toggleWatched() {
        const token = this.token;
        const m = this.model;
        const value = !m.watched;
        this.overrides.watched = { value, at: Date.now() };
        this.rebuild();
        T.toast(value ? "Marked as watched" : "Marked as not watched");
        const { dispatch } = coreApi();
        try { if (dispatch) await dispatch({ action: "MetaDetails", args: { action: "MarkAsWatched", args: value } }, "meta_details"); }
        catch (err) { say("tv2 watched", err && err.message); }
        if (token !== this.token) return true;
        this.later(() => this.tick(), 900);
        return true;
      },

      async markEpisode(v, value) {
        if (!v) return false;
        const token = this.token;
        const eps = this.overrides.episodes || (this.overrides.episodes = {});
        eps[v.id] = { value, at: Date.now() };
        this.rebuild();
        T.toast(value ? `${epLabel(v) || "Episode"} marked as watched` : `${epLabel(v) || "Episode"} marked as not watched`);
        const { dispatch } = coreApi();
        try { if (dispatch) await dispatch({ action: "MetaDetails", args: { action: "MarkVideoAsWatched", args: [v, value] } }, "meta_details"); }
        catch (err) { say("tv2 episode watched", err && err.message); }
        if (token !== this.token) return true;
        this.later(() => this.tick(), 900);
        return true;
      },

      async trailer() {
        const token = this.token;
        const m = this.model;
        let key = m.videos[0] && m.videos[0].key;
        if (!key && this.extrasDone) {
          await Promise.race([this.extrasDone, new Promise((r) => setTimeout(r, 4000))]);
          if (token !== this.token) return true;
          key = this.model && this.model.videos[0] && this.model.videos[0].key;
        }
        if (!key && typeof trailer !== "undefined" && trailer && typeof trailer.idFor === "function") {
          key = await trailer.idFor({ type: m.type, id: m.id }, this.extra.info || null).catch(() => null);
          if (token !== this.token) return true;
        }
        if (!key) { T.toast(`There's no trailer for ${m.name}`); return true; }
        return this.playVideo({ key, name: `${m.name} trailer` });
      },

      playVideo(v) {
        if (!v || !v.key) return false;
        const m = this.model;
        if (typeof theatre === "undefined" || !theatre || typeof theatre.open !== "function") { T.toast("Trailers can't play here"); return true; }
        theatre.open({ id: v.key, start: 0, title: m ? m.name : v.name, logo: m ? m.logo : "", onFail: () => T.toast("This video can't play here") });
        return true;
      },

      openTitle(x) {
        if (!x || !x.id) return false;
        go(`/detail/${encodeURIComponent(x.type || "movie")}/${encodeURIComponent(x.id)}`);
        this.later(() => this.ensure(), 0);
        return true;
      },

      openBrowse(spec) {
        const browse = T.get("browse");
        if (browse && typeof browse.open === "function") { browse.open(spec); return true; }
        go("/discover");
        return true;
      },

      openBrand(b) {
        if (!b) return false;
        return this.openBrowse({ from: b.kind === "network" ? "Network" : "Production", kind: b.kind, id: b.id, name: b.name, [b.kind === "network" ? "network" : "company"]: b.id });
      },
    };

    T.register("title", titleMod);
    return titleMod;
  })();
}
