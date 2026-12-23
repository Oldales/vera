  // ---------------------------------------------------------------------------
  // Vera (REV 137): For you's passive signals on Windows and the TV, as the phone notes them natively (Stremio.kt).
  // "seen": a For you card half on screen for a second on Home while someone is using the app (input in the last
  // minute). "dwell": how long a title's page was open in the foreground (not one opened to play). Only noted
  // (veraSearch.noteForYouSignal): nothing on screen changes, and kids profiles note nothing.
  // ---------------------------------------------------------------------------
  const forYouSignals = typeof __VERA_TARGET__ === "undefined" || __VERA_TARGET__ !== "mobile" ? {
    ACTIVE_MS: 60000,
    SETTLE_MS: 1000,
    BATCH_MS: 250,
    INPUTS: ["keydown", "pointerdown", "wheel"],
    lastInputAt: 0, // (no input yet: nothing counts as seen until there's some)
    started: false,
    onInput: null,
    onRoute: null,
    onLeave: null,
    io: null,
    observed: new WeakSet(),
    timers: new Map(),
    batch: [],
    batchTimer: 0,
    batchViewer: null,
    batchSid: null,
    detail: null,
    suppressedKey: "",

    viewer() {
      try { return typeof viewers !== "undefined" && viewers.current ? viewers.current() || null : null; } catch (_) { return null; }
    },
    isKids(cur) {
      const fromRestrict = typeof restrict !== "undefined" && restrict && typeof restrict.kidsAge === "function" ? (Number(restrict.kidsAge()) || 0) : 0;
      if (typeof viewerIsRestricted === "function") return viewerIsRestricted(cur, fromRestrict);
      if (fromRestrict > 0) return true;
      if (!cur || typeof cur !== "object") return false;
      const maxAge = typeof cur.maxAge === "boolean" ? 0 : Number(cur.maxAge);
      return !!cur.kids || (Number.isFinite(maxAge) && maxAge > 0);
    },
    // (the same viewer, and Stremio profile, as when it started, and not a kids one)
    same(cur, viewerId, sid) {
      return !!cur && !this.isKids(cur) && cur.id === viewerId && (cur.stremioId || null) === sid;
    },
    active() {
      return this.lastInputAt > 0 && Date.now() - this.lastInputAt <= this.ACTIVE_MS;
    },
    // (the profile picker or TV2 welcome overlay open: dx.bi's, or the TV's own)
    pickerOpen() {
      const picker = typeof __VERA_TARGET__ === "undefined" || __VERA_TARGET__ === "tv" ? ".dxe-who, .vera-tv2-who, .vera-tv2-welcome" : ".dxe-who";
      return !!(typeof document !== "undefined" && document.querySelector && document.querySelector(picker));
    },
    note(viewerId, payload) {
      if (typeof veraSearch === "undefined" || !veraSearch || typeof veraSearch.noteForYouSignal !== "function") return;
      try { veraSearch.noteForYouSignal(viewerId, payload); } catch (err) { log("for you signal failed", err); }
    },

    start() {
      if (this.started || typeof window === "undefined" || typeof window.addEventListener !== "function") return;
      this.started = true;
      if (!this.onInput) this.onInput = () => {
        const wasActive = this.active();
        this.lastInputAt = Date.now();
        // (first real input after startup, idle, or picker dismissal: start observing Home cards already on screen)
        if ((!wasActive || !this.io) && typeof document !== "undefined" && !document.hidden && currentRoute() === "board" && typeof forYou !== "undefined" && (forYou.el || forYou.freshEl)) {
          this.observeRows([forYou.el, forYou.freshEl]);
        }
      };
      if (!this.onRoute) this.onRoute = () => {
        this.syncDetail(false);
        if (document.hidden || currentRoute() !== "board") this.cancelPendingSeen();
      };
      if (!this.onLeave) this.onLeave = () => {
        this.flushDetail("leave");
        if (typeof veraSearch !== "undefined" && typeof veraSearch.flushForYouSignals === "function") { try { veraSearch.flushForYouSignals(); } catch (_) { /* signals only */ } }
        if (typeof store !== "undefined" && typeof store.flush === "function") { try { store.flush(); } catch (_) { /* signals only */ } }
      };
      for (const type of this.INPUTS) window.addEventListener(type, this.onInput, { capture: true, passive: true });
      window.addEventListener("popstate", this.onRoute);
      window.addEventListener("pagehide", this.onLeave);
    },
    destroy() {
      this.flushDetail("leave");
      this.detail = null;
      this.suppressedKey = "";
      this.resetSeen();
      if (this.started && typeof window !== "undefined" && typeof window.removeEventListener === "function") {
        for (const type of this.INPUTS) window.removeEventListener(type, this.onInput, { capture: true });
        window.removeEventListener("popstate", this.onRoute);
        window.removeEventListener("pagehide", this.onLeave);
      }
      this.started = false;
      this.lastInputAt = 0;
    },

    // ---- seen ----
    observeRows(rows) {
      if (typeof IntersectionObserver !== "function" || !Array.isArray(rows)) return;
      if (document.hidden || currentRoute() !== "board" || !this.active() || this.pickerOpen()) return;
      const cur = this.viewer();
      if (!cur || this.isKids(cur)) return;
      for (const row of rows) {
        if (!row || typeof row.querySelectorAll !== "function") continue;
        let links;
        try { links = row.querySelectorAll('a[href*="/detail/"]'); } catch (_) { continue; }
        for (const el of links || []) {
          if (!el || typeof el !== "object" || this.observed.has(el)) continue;
          if (!this.io) this.io = new IntersectionObserver((entries) => this.onSeen(entries), { threshold: 0.5 });
          this.observed.add(el);
          try { this.io.observe(el); } catch (_) { /* not an element */ }
        }
      }
    },
    onSeen(entries) {
      for (const entry of entries || []) {
        const el = entry && entry.target;
        if (!el) continue;
        const pending = this.timers.get(el);
        if (!entry.isIntersecting || entry.intersectionRatio < 0.5) {
          if (pending) { clearTimeout(pending); this.timers.delete(el); }
          continue;
        }
        if (pending) continue;
        const cur = this.viewer();
        if (!cur || !cur.id || this.isKids(cur)) continue;
        const viewerId = cur.id, sid = cur.stremioId || null;
        this.timers.set(el, setTimeout(() => {
          this.timers.delete(el);
          this.settle(el, viewerId, sid);
        }, this.SETTLE_MS));
      }
    },
    card(el) {
      let href = "";
      try { href = (typeof el.getAttribute === "function" && el.getAttribute("href")) || el.href || ""; } catch (_) { href = ""; }
      const m = /\/detail\/(movie|series)\/(tt\d+)(?:\/|$|\?)/.exec(String(href));
      if (!m) return null;
      let name = "";
      try {
        name = (typeof el.getAttribute === "function" && el.getAttribute("title")) || el.title ||
          el.querySelector('[class*="title-label"]')?.textContent?.trim() || "";
      } catch (_) { name = ""; }
      return { id: m[2], type: m[1], name: String(name || "").slice(0, 120) };
    },
    settle(el, viewerId, sid) {
      if (document.hidden || currentRoute() !== "board" || this.pickerOpen() || !this.active()) {
        // (drop observer so already-visible cards get observed again once the user is back/active)
        this.cancelPendingSeen();
        return;
      }
      if (!el.isConnected || !this.same(this.viewer(), viewerId, sid)) return;
      const card = this.card(el);
      if (!card) return;
      if (this.batch.length && (this.batchViewer !== viewerId || this.batchSid !== sid)) this.batch = [];
      this.batchViewer = viewerId;
      this.batchSid = sid;
      if (!this.batch.some((x) => x.id === card.id)) this.batch.push(card);
      if (!this.batchTimer) this.batchTimer = setTimeout(() => this.emitSeen(), this.BATCH_MS);
    },
    emitSeen() {
      this.batchTimer = 0;
      const items = this.batch, viewerId = this.batchViewer, sid = this.batchSid;
      this.batch = [];
      this.batchViewer = null;
      this.batchSid = null;
      if (!items.length || !this.same(this.viewer(), viewerId, sid)) return;
      for (let i = 0; i < items.length; i += 30) this.note(viewerId, { kind: "seen", items: items.slice(i, i + 30) });
    },
    // (off Home or hidden: cards waiting to settle don't count. Observed again from scratch when Home's back, so the
    // ones on screen then get their second)
    cancelPendingSeen() {
      for (const t of this.timers.values()) clearTimeout(t);
      this.timers.clear();
      if (this.io) { try { this.io.disconnect(); } catch (_) { /* gone */ } }
      this.io = null;
      this.observed = new WeakSet();
    },
    resetSeen() {
      this.cancelPendingSeen();
      if (this.batchTimer) clearTimeout(this.batchTimer);
      this.batchTimer = 0;
      this.batch = [];
      this.batchViewer = null;
      this.batchSid = null;
    },

    // ---- dwell ----
    // (a series' episodes are the same page: only another title starts another session)
    route() {
      const hash = String((typeof location !== "undefined" && location.hash) || "").replace(/^#/, "");
      const m = /^\/detail\/(movie|series)\/(tt\d+)(?:\/|$|\?)/.exec(hash);
      return m ? { type: m[1], id: m[2] } : null;
    },
    readDomTitle() {
      try {
        const text = (document.querySelector(".vt-name") || document.querySelector('[class*="meta-info-container"] [class*="logo-placeholder"]'))?.textContent?.trim();
        if (text) return String(text).slice(0, 120);
        const img = document.querySelector('[class*="meta-info-container"] img[class*="logo"]');
        const alt = (img && (typeof img.getAttribute === "function" ? img.getAttribute("alt") : img.alt)) || "";
        return String(alt).trim().slice(0, 120);
      } catch (_) { return ""; }
    },
    titleName(type, id, allowDom = true, staleDomName = "") {
      let name = "";
      try { name = (typeof coreMeta !== "undefined" && coreMeta && typeof coreMeta.get === "function" ? coreMeta.get(type, id)?.name : "") || ""; } catch (_) { name = ""; }
      if (!name && allowDom) {
        const dom = this.readDomTitle();
        if (dom && (!staleDomName || dom !== staleDomName)) name = dom;
      }
      return String(name || "").slice(0, 120);
    },
    syncDetail(allowDom = true) {
      const now = Date.now();
      const r = this.route();
      const key = r ? `${r.type}:${r.id}` : "";
      let fromOtherDetail = !!(this.detail && this.detail.key !== key);
      if (this.suppressedKey) {
        if (!r || key !== this.suppressedKey) {
          if (r && key !== this.suppressedKey) fromOtherDetail = true;
          this.suppressedKey = "";
        } else return;
      }
      if (this.detail && this.detail.key !== key) this.flushDetail("route");
      if (!r) return;
      const s = this.detail;
      if (s) {
        if (document.hidden) {
          if (s.shownAt > 0) { s.accMs += Math.max(0, now - s.shownAt); s.shownAt = 0; }
        } else if (s.shownAt === 0) s.shownAt = now;
        if (!s.name) s.name = this.titleName(s.type, s.id, allowDom, s.staleDomName);
        return;
      }
      const cur = this.viewer();
      if (!cur || !cur.id) return;
      const intent = typeof quickPlay !== "undefined" && quickPlay ? quickPlay.intent : null;
      const intentHash = intent && typeof intent.hash === "string" ? intent.hash : "";
      const intentMatches = !intentHash || new RegExp(`/${r.id}(?:$|/|\\?)`).test(intentHash);
      this.detail = {
        key,
        type: r.type,
        id: r.id,
        name: this.titleName(r.type, r.id, false),
        staleDomName: fromOtherDetail ? this.readDomTitle() : "",
        viewerId: cur.id,
        stremioId: cur.stremioId || null,
        kids: this.isKids(cur),
        viaPlay: !!(intent && Number.isFinite(intent.at) && now - intent.at <= 8000 && intentMatches),
        accMs: 0,
        shownAt: document.hidden ? 0 : now,
      };
    },
    flushDetail(reason) {
      const s = this.detail;
      if (!s) return;
      this.detail = null;
      let ms = s.accMs;
      if (s.shownAt > 0) ms += Math.max(0, Date.now() - s.shownAt);
      if (s.viaPlay || s.kids || ms < 400) return;
      if (reason === "route" && currentRoute() === "player" && ms < 2500) return;
      if (!this.same(this.viewer(), s.viewerId, s.stremioId)) return;
      const name = s.name || this.titleName(s.type, s.id, reason !== "route", s.staleDomName);
      this.note(s.viewerId, { kind: "dwell", id: s.id, type: s.type, name: name || "", ms: Math.round(ms) });
    },
    onViewerSwitch() {
      const r = this.route();
      this.flushDetail("switch");
      if (typeof veraSearch !== "undefined" && typeof veraSearch.flushForYouSignals === "function") { try { veraSearch.flushForYouSignals(); } catch (_) { /* signals only */ } }
      this.suppressedKey = r ? `${r.type}:${r.id}` : "";
      this.resetSeen();
    },
    discard() {
      const r = this.route();
      this.detail = null;
      this.suppressedKey = r ? `${r.type}:${r.id}` : "";
      this.resetSeen();
    },
  } : { observeRows() {}, resetSeen() {}, cancelPendingSeen() {}, syncDetail() {}, flushDetail() {}, onViewerSwitch() {}, discard() {}, start() {}, destroy() {} };
  // Vera (REV 137): never leak outgoing account's open dwell into the next account
  accountSession.onAccountSwitch("forYouSignals", () => forYouSignals.discard());
