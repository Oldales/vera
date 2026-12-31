  function hoursText(sec) {
    const s = Math.round(sec || 0);
    if (s < 60) return s ? "<1m" : "0m";
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    return h ? `${h}h ${String(m).padStart(2, "0")}m` : `${m}m`;
  }

  const stats = {
    data: null,
    video: null,
    last: 0,
    media: null,
    mediaHash: null,
    unsaved: 0,

    empty() {
      return { v: 1, since: Date.now(), days: {}, hours: {}, titles: {}, genres: {} };
    },

    load() {
      const saved = store.get(viewers.key("stats"), null);
      if (this.veraShareTimer) { clearTimeout(this.veraShareTimer); this.veraShareTimer = 0; }
      this.viewerId = viewers.current().id;
      this.unsaved = 0;
      this.veraUnshared = false;
      this.last = 0;
      this.allCache = null;
      this.data = saved && saved.v === 1 ? saved : this.empty();
      // Vera: time this device hasn't shared yet goes to the profile's other devices soon (17b)
      const own = store.data[viewers.key("stats")], copy = store.get(this.shareKey() + this.device(), null);
      if (own && Object.keys(this.data.days).length && (!copy || copy.at < own.t)) { const d = this.data, vid = this.viewerId; this.veraShareTimer = setTimeout(() => { this.veraShareTimer = 0; if (this.data === d && this.viewerId === vid && store.data["stats:" + vid] === own) this.share(d, true, vid); }, 10000); }
    },

    ensure() {
      this.veraSyncViewer();
      const video = settings.watchStats && currentRoute() === "player" ? document.querySelector('[class*="player-container"] video') : null;
      if (video !== this.video) {
        if (this.video) {
          for (const t of ["timeupdate", "pause", "seeking", "ended"]) this.video.removeEventListener(t, this.onEvent);
          this.veraDiary("closes");
          this.flush();
        }
        this.video = video;
        this.last = 0;
        if (video) {
          for (const t of ["timeupdate", "pause", "seeking", "ended"]) video.addEventListener(t, this.onEvent);
          this.mediaHash = null; // (Vera: the same address again is another playback)
        }
      }
      if (video && this.mediaHash !== location.hash) this.loadMedia();
    },

    async loadMedia() {
      const hash = (this.mediaHash = location.hash);
      this.media = null;
      this.veraDiaryOpens(hash);
      // Vera: time counted while the title is still being looked up goes to it once it's known (the first
      // progress report of every title and episode used to count for the day only)
      const wait = (this.veraTitleWait = { hash, data: this.data, sec: 0 });
      const { getState } = core();
      for (let i = 0; i < 20 && getState && !this.media; i++) {
        try {
          const s = await getState("player");
          const sel = s && s.selected;
          const mp = sel && (sel.metaRequest || sel.streamRequest) && (sel.metaRequest || sel.streamRequest).path;
          const meta = s && s.metaItem && s.metaItem.type === "Ready" ? s.metaItem.content : null;
          if (mp && meta) {
            const links = Array.isArray(meta.links) ? meta.links : [];
            const genres = (meta.genres && meta.genres.length ? meta.genres : links.filter((l) => l && l.category === "Genres").map((l) => l.name)).slice(0, 3);
            this.media = { id: mp.id, type: mp.type, name: String(meta.name || "").slice(0, 80), poster: typeof meta.poster === "string" ? meta.poster.slice(0, 300) : "", genres };
          }
        } catch (_) { /* not ready yet */ }
        if (this.mediaHash !== hash) return;
        if (!this.media) await new Promise((r) => setTimeout(r, 500));
      }
      if (this.veraTitleWait !== wait) return;
      this.veraTitleWait = null;
      // (only into the stats it was counted in: a profile switched to meanwhile has stats of its own)
      if (this.media && wait.sec > 0 && wait.data === this.data) {
        this.addTitle(this.media, wait.sec, new Date());
        if (!this.unsaved) this.unsaved = 1e-3; // (so the next flush saves it)
      }
    },

    onEvent: (e) => stats.tick(e.type),

    // Vera: the watch diary hears of the page's own video, on Windows (vera/stats/plays.js). On a phone or a TV the app's own
    // player tells it (vera/bridge/playback/diary.js)
    veraDiary(what, ...about) {
      if (typeof __VERA_TARGET__ !== "undefined" && __VERA_TARGET__ !== "desktop") return;
      if (typeof veraStats !== "undefined") veraStats.pageVideo(what, ...about);
    },

    // Vera: what the page's video is, for the diary. On its own, as the diary also needs the stream: just after a move to the
    // next episode, Stremio's state can still have the last one
    async veraDiaryOpens(hash) {
      this.veraDiary("opens");
      if (typeof __VERA_TARGET__ !== "undefined" && __VERA_TARGET__ !== "desktop") return;
      const { getState } = core(), video = this.veraVideoOf(hash);
      let selected = null, meta = null;
      for (let i = 0; i < 20 && getState && !meta; i++) {
        try {
          const s = await getState("player");
          if (s?.selected?.streamRequest?.path?.id === video) {
            selected = s.selected;
            meta = s.metaItem?.type === "Ready" ? s.metaItem.content : null;
          }
        } catch (_) { /* not ready yet */ }
        if (this.mediaHash !== hash || !this.video) return;
        if (!meta) await new Promise((r) => setTimeout(r, 500));
        if (this.mediaHash !== hash || !this.video) return;
      }
      if (selected) this.veraDiary("plays", { selected, meta }); // (without its details: they never came)
    },

    // Vera: the film or episode a player address is for ("#/player/<stream>/<addon>/<addon>/<type>/<id>/<video>")
    veraVideoOf(hash) {
      const parts = hash.split("?")[0].split("/");
      try { return parts.length >= 8 ? decodeURIComponent(parts[7]) : ""; } catch (_) { return ""; }
    },

    tick(type) {
      this.veraSyncViewer();
      const v = this.video;
      if (type === "ended") this.veraDiary("ended");
      const now = performance.now();
      if (type !== "timeupdate" || !v || v.paused || v.seeking) {
        this.last = 0;
        return;
      }
      // Count wall-clock time between updates while playing; gaps over 3s (stalls, sleep) don't count
      const sec = this.last && now - this.last < 3000 && v.readyState >= 3 ? (now - this.last) / 1000 : 0;
      if (sec) this.add(sec);
      this.veraDiary("played", sec, v);
      this.last = now;
    },

    add(sec) {
      const d = this.data;
      const date = new Date();
      const day = dayKey(date);
      d.days[day] = (d.days[day] || 0) + sec;
      const hour = deviceClock.wall(date).h;
      d.hours[hour] = (d.hours[hour] || 0) + sec;
      const m = this.media;
      const wait = this.veraTitleWait;
      if (m) this.addTitle(m, sec, date);
      else if (wait && wait.hash === this.mediaHash && wait.data === d) wait.sec += sec; // Vera: still looking it up
      this.unsaved += sec;
      if (this.unsaved >= 30) this.flush(true); // Vera: while it counts (17b)
    },

    addTitle(m, sec, date) {
      const d = this.data;
      const year = String(date.getFullYear());
      const t = d.titles[m.id] || (d.titles[m.id] = { n: m.name, type: m.type, p: m.poster, s: 0, y: {} });
      t.n = m.name || t.n;
      t.p = m.poster || t.p;
      t.s += sec;
      t.y[year] = (t.y[year] || 0) + sec;
      t.last = Date.now();
      for (const g of m.genres) {
        const entry = d.genres[g] || (d.genres[g] = {});
        entry[year] = (entry[year] || 0) + sec;
      }
    },

    flush(periodic) {
      if (typeof veraStats !== "undefined") veraStats.flushDiary(); // Vera: before the early returns, so it hears every flush
      if (!periodic && this.data && !this.unsaved && this.veraUnshared) { this.share(this.data, true, this.viewerId || viewers.current().id); return; } // Vera: 17b
      if (!this.data || !this.unsaved) return;
      this.unsaved = 0;
      const d = this.data;
      // keep it compact: about two years of days, and the 400 most watched titles
      const days = Object.keys(d.days).sort();
      for (const k of days.slice(0, Math.max(0, days.length - 800))) delete d.days[k];
      const titles = Object.entries(d.titles);
      if (titles.length > 400) {
        titles.sort((a, b) => b[1].s - a[1].s);
        for (const [id] of titles.slice(400)) delete d.titles[id];
      }
      const vid = this.viewerId || viewers.current().id;
      store.set("stats:" + vid, d);
      this.share(d, !periodic, vid); // Vera: section 17b (while it counts, every 2 minutes; else now; pinned to loaded viewer)
    },

    // Vera: keep stats.data aligned with the active viewer without losing pre-switch time
    veraSyncViewer() {
      const cur = viewers.current().id;
      if (!this.data) { this.load(); return; }
      if (this.viewerId && this.viewerId !== cur) {
        this.flush();
        this.last = 0;
        this.load();
      }
    },

    // Vera: Delete all takes these stats too, also what is still in memory, and they start again from now. [until]: only
    // stats that began before that moment, so one Delete all, heard twice, doesn't take what was counted since.
    // [everywhere]: the copies that the profile's other devices shared too (each of those forgets its own when it hears)
    veraForget(viewerId, { until = Infinity, everywhere = false } = {}) {
      const mine = this.viewerId === viewerId && !!this.data;
      const kept = mine ? this.data : store.get("stats:" + viewerId, null);
      const shared = `statsShare:${viewerId}_`, own = shared + this.device();
      if (kept && Number(kept.since) >= until) return;
      if (mine) {
        if (this.veraShareTimer) { clearTimeout(this.veraShareTimer); this.veraShareTimer = 0; }
        this.unsaved = 0;
        this.veraTitleWait = null;
      }
      if (kept) store.set("stats:" + viewerId, null);
      for (const k of Object.keys(store.data)) {
        // (a viewer id that is another's beginning, "a" of "a_b", isn't this one: device ids have no "_")
        if (k.startsWith(shared) && !k.slice(shared.length).includes("_") && (everywhere || k === own) && store.get(k, null)) store.set(k, null);
      }
      if (mine) this.load();
    },

    // Vera: the watch diary has its first line of this viewer on this device. From that line's day on the lines count, so the
    // titles' old totals are kept as they were before it, once (WatchDiarySpec.lean section 11): before, what veraBefore said
    // when that line began. The first save can come hours later, when more has been played (recorder.js, a page that sleeps)
    veraBefore(viewerId) {
      const d = this.viewerId === viewerId && this.data ? this.data : store.get("stats:" + viewerId, null);
      if (d && d.old) return null;
      const titles = Object.entries((d && d.v === 1 && d.titles) || {}).map(([id, t]) => [id, { n: t.n, type: t.type, s: Math.round(t.s) }]);
      return Object.fromEntries(titles.filter(([, t]) => t.s > 0));
    },
    veraCutover(viewerId, day, before) {
      const key = "stats:" + viewerId, saved = this.viewerId === viewerId && this.data ? this.data : store.get(key, null);
      const d = saved && saved.v === 1 ? saved : this.empty();
      if (d.old) return;
      d.old = { day, titles: before || {} };
      store.set(key, d);
      this.share(d, true, viewerId);
    },

    // Vera: a viewer's stats on every device, each by itself: this one's first, then the copies the others shared
    veraOld(viewerId) {
      const shared = `statsShare:${viewerId}_`, own = shared + this.device();
      const others = Object.keys(store.data).filter((k) => k.startsWith(shared) && k !== own && !k.slice(shared.length).includes("_"));
      const mine = this.viewerId === viewerId && this.data ? this.data : store.get("stats:" + viewerId, null);
      return [mine, ...others.map((k) => store.get(k, null))].filter((one) => one && one.v === 1);
    },

    // Vera: this device's id for its shared copy (never synced: each device has its own)
    device() {
      let id = store.get("statsDevice", null);
      if (!/^[a-z0-9]{10}$/.test(String(id))) {
        const bytes = new Uint8Array(10);
        crypto.getRandomValues(bytes);
        id = Array.from(bytes, (b) => "abcdefghijklmnopqrstuvwxyz0123456789"[b % 36]).join("");
        store.set("statsDevice", id);
      }
      return id;
    },
    shareKey(vid) { return (vid ? "stats:" + vid : viewers.key("stats")).replace(/^stats:/, "statsShare:") + "_"; },
    // Vera: this device's stats, compact, for the profile's other devices (at most every 2 minutes; force: now)
    share(d, force, vid) {
      if (!d) return;
      // (held back: the next flush that isn't a periodic one shares it)
      if (!force && Date.now() - (this.sharedAt || 0) < 120000) { this.veraUnshared = true; return; }
      const r = (n) => Math.round(Number(n) || 0);
      const each = (o) => Object.fromEntries(Object.entries(o || {}).map(([k, v]) => [k, r(v)]));
      const days = {};
      let totalSec = 0;
      for (const k of Object.keys(d.days).sort().slice(-800)) {
        const s = r(d.days[k]);
        if (s > 0) { days[k] = s; totalSec += s; }
      }
      const key = this.shareKey(vid) + this.device();
      // Never create a brand-new 0-second statsShare row (e.g. a sub-second preview or empty emulator install),
      // and do not stamp sharedAt when nothing was shared so a real watch seconds later is not throttled.
      if (totalSec <= 0 && !store.get(key, null)) { this.veraUnshared = false; return; }
      this.sharedAt = Date.now();
      const titles = Object.entries(d.titles).sort((a, b) => b[1].s - a[1].s).map(([id, t]) => [id, { n: t.n, type: t.type, p: t.p, s: r(t.s), y: each(t.y), last: t.last }]);
      const out = { v: 1, since: d.since, at: Date.now(), days, hours: each(d.hours), titles: {}, genres: Object.fromEntries(Object.entries(d.genres).map(([g, y]) => [g, each(y)])), ...(d.old && { old: { day: d.old.day, titles: {} } }) };
      const old = Object.entries((d.old && d.old.titles) || {}).sort((a, b) => b[1].s - a[1].s);
      // (the most watched titles that fit in 40 KB with the rest, in UTF-8 bytes as the sync service counts them:
      // a title in Japanese takes three bytes a letter)
      const size = (o) => new TextEncoder().encode(JSON.stringify(o)).length;
      const fill = (into, list) => {
        for (let n = Math.min(list.length, 200); ; n = Math.floor(n * 0.7)) {
          into.titles = Object.fromEntries(list.slice(0, n));
          if (size(out) <= 40000 || n === 0) return;
        }
      };
      fill(out, titles);
      if (size(out) > 40000) return;
      // (then what was before the diary, in the room that is left: the page of today adds up the others' titles. One with the
      // same name there has only its seconds here)
      if (out.old) fill(out.old, old.map(([id, t]) => [id, out.titles[id] && out.titles[id].n === t.n && out.titles[id].type === t.type ? { s: t.s } : t]));
      store.set(key, out);
      this.veraUnshared = false;
    },
    // Vera: this profile's stats on every device: this device's own, and the copies its other devices shared
    all() {
      this.veraSyncViewer();
      const mine = this.shareKey();
      const others = Object.keys(store.data).filter((k) => k.startsWith(mine) && k !== mine + this.device()).map((k) => store.get(k, null)).filter((x) => x && x.v === 1);
      const sig = mine + "|" + (store.data[viewers.key("stats")] || {}).t + "|" + others.map((o) => o.at).join(",") + "|" + this.unsaved;
      if (this.allCache && this.allCache.sig === sig && this.allCache.data === this.data) return this.allCache.out;
      const out = JSON.parse(JSON.stringify(this.data));
      for (const o of others) {
        if (o.since && (!out.since || o.since < out.since)) out.since = o.since;
        for (const [k, v] of Object.entries(o.days || {})) out.days[k] = (out.days[k] || 0) + (Number(v) || 0);
        for (const [k, v] of Object.entries(o.hours || {})) out.hours[k] = (out.hours[k] || 0) + (Number(v) || 0);
        for (const [id, t] of Object.entries(o.titles || {})) {
          const x = out.titles[id] || (out.titles[id] = { n: t.n, type: t.type, p: t.p, s: 0, y: {} });
          x.n = x.n || t.n;
          x.p = x.p || t.p;
          x.s += Number(t.s) || 0;
          for (const [y, v] of Object.entries(t.y || {})) x.y[y] = (x.y[y] || 0) + (Number(v) || 0);
          if ((t.last || 0) > (x.last || 0)) x.last = t.last;
        }
        for (const [g, ys] of Object.entries(o.genres || {})) {
          const e = out.genres[g] || (out.genres[g] = {});
          for (const [y, v] of Object.entries(ys || {})) e[y] = (e[y] || 0) + (Number(v) || 0);
        }
      }
      this.allCache = { sig, data: this.data, out };
      return out;
    },

    sumDays(from, to) {
      let s = 0;
      for (const [k, v] of Object.entries(this.all().days)) if (k >= from && k <= to) s += v; // Vera: every device's (17b)
      return s;
    },

    // What Your stats shows (the panel here, and the phone app's own screen). [opts.weekStart]: the day the
    // week starts on where the viewer lives (0 Sunday … 6 Saturday; Monday when not given)
    summary(opts) {
      this.veraSyncViewer();
      const d = this.all(); // Vera: every device's (17b)
      const now = new Date();
      const thisYear = String(now.getFullYear());
      const today = dayKey(now);
      const weekStart = new Date(now);
      const firstDay = opts && Number.isInteger(opts.weekStart) && opts.weekStart >= 0 && opts.weekStart <= 6 ? opts.weekStart : 1;
      weekStart.setDate(now.getDate() - ((now.getDay() - firstDay + 7) % 7));
      // Vera: the year Most watched, Top genres, Busiest day and the titles watched cover (`year`). A new year
      // starts out empty, so until January 15 it's last year's while that has titles in it
      const lastYear = String(now.getFullYear() - 1);
      const earlyJanuary = now.getMonth() === 0 && now.getDate() <= 14;
      const year = earlyJanuary && Object.values(d.titles).some((t) => t.y && t.y[lastYear] > 0) ? lastYear : thisYear;
      const tiles = [
        ["Today", this.sumDays(today, today)],
        ["This week", this.sumDays(dayKey(weekStart), today)],
        ["This month", this.sumDays(`${thisYear}-${String(now.getMonth() + 1).padStart(2, "0")}-01`, today)],
        [thisYear, this.sumDays(`${thisYear}-01-01`, today)],
      ];
      // last 30 days
      const bars = [];
      for (let i = 29; i >= 0; i--) {
        const day = new Date(now);
        day.setDate(now.getDate() - i);
        bars.push({ day, sec: d.days[dayKey(day)] || 0 });
      }
      const top = Object.entries(d.titles).map(([id, t]) => ({ id, ...t, ys: (t.y && t.y[year]) || 0 })).filter((t) => t.ys > 0).sort((a, b) => b.ys - a.ys).slice(0, 6);
      const genres = Object.entries(d.genres).map(([g, y]) => [g, y[year] || 0]).filter(([, s]) => s > 0).sort((a, b) => b[1] - a[1]).slice(0, 6);
      const hourPeak = Object.entries(d.hours).sort((a, b) => b[1] - a[1])[0];
      const weekday = {};
      for (const [k, v] of Object.entries(d.days)) {
        if (!k.startsWith(year)) continue;
        const wd = new Date(k + "T12:00:00").toLocaleDateString(undefined, { weekday: "long" });
        weekday[wd] = (weekday[wd] || 0) + v;
      }
      const dayPeak = Object.entries(weekday).sort((a, b) => b[1] - a[1])[0];
      const watched = stremioLibrary().filter((i) => i.state.lastWatched);
      // Vera: titles watched in `year`, from these stats (what the rest of the page counts)
      const inYear = Object.values(d.titles).filter((t) => t.y && t.y[year] > 0);
      return {
        year, thisYear, tiles, streak: this.streaks(), bars, top, genres, hourPeak, dayPeak,
        movies: watched.filter((i) => i.type === "movie").length,
        series: watched.filter((i) => i.type === "series").length,
        watched: { movies: inYear.filter((t) => t.type === "movie").length, series: inYear.filter((t) => t.type === "series").length, all: inYear.length },
        total: Object.values(d.days).reduce((s, v) => s + v, 0),
      };
    },

    // Time watched in the app's own player (on a TV or phone the page's video isn't the one playing)
    played(sec) {
      if (!settings.watchStats || !(sec > 0)) return;
      this.veraSyncViewer();
      if (this.mediaHash !== location.hash) this.loadMedia();
      this.add(sec);
    },

    streaks() {
      const all = this.all(); // Vera: every device's (17b)
      const days = new Set(Object.keys(all.days).filter((k) => all.days[k] >= 60));
      let best = 0;
      let run = 0;
      let prev = null;
      for (const k of [...days].sort()) {
        const d = new Date(k + "T12:00:00");
        run = prev && (d - prev) / 86400000 < 1.5 ? run + 1 : 1;
        best = Math.max(best, run);
        prev = d;
      }
      let current = 0;
      const cursor = new Date();
      if (!days.has(dayKey(cursor))) cursor.setDate(cursor.getDate() - 1); // today not watched yet still keeps yesterday's streak
      while (days.has(dayKey(cursor))) {
        current++;
        cursor.setDate(cursor.getDate() - 1);
      }
      return { current, best };
    },
  };
  // (another account's Watch stats start from nothing)
  accountSession.onAccountSwitch("stats", () => {
    if (stats.veraShareTimer) { clearTimeout(stats.veraShareTimer); stats.veraShareTimer = 0; }
    stats.data = null;
    stats.unsaved = 0;
    stats.veraUnshared = false;
    stats.allCache = null;
    stats.sharedAt = 0;
    stats.load();
  });
