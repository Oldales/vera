  // Vera: a series' episode pictures that Cinemeta's picture server lacks, from another installed addon
  // (vera/patch.mjs section 21). Each season is checked once (a picture at each end); a season that doesn't
  // load takes the other addon's pictures by episode id when that addon counts the same episodes in it.
  const veraPictures = {
    BAD: /^https:\/\/episodes\.metahub\.space\//,
    seasons: new Map(), // "id:season" -> "checking" | "ok" | "broken" (a check that timed out is tried again next time)
    others: new Map(), // id -> "pending" | [{ pics: Map(videoId -> url), counts: Map(season -> n) }, …] in addon order
    timer: null,
    fix(model, state) {
      if (model !== "meta_details" && model !== "player") return;
      // (the title page holds { addon, content: Ready<meta> }; the player holds Ready<meta> itself)
      const item = state.metaItem;
      const ready = item && item.content && item.content.type === "Ready" ? item.content : item && item.type === "Ready" ? item : null;
      const meta = ready ? ready.content : null;
      if (!meta || meta.type !== "series" || typeof meta.id !== "string" || !/^tt\d+$/.test(meta.id) || !Array.isArray(meta.videos)) return;
      const ours = new Map();
      for (const v of meta.videos) {
        if (!v || typeof v.thumbnail !== "string" || !this.BAD.test(v.thumbnail)) continue;
        if (!ours.has(v.season)) ours.set(v.season, []);
        ours.get(v.season).push(v);
      }
      const from = item.addon && item.addon.manifest ? item.addon.manifest.id : null;
      for (const [season, videos] of ours) {
        const key = meta.id + ":" + season;
        const seen = this.seasons.get(key);
        if (seen === undefined) { this.check(key, videos); continue; }
        if (seen !== "broken") continue;
        const others = this.others.get(meta.id);
        if (others === undefined) { this.fetchOthers(meta.id, from); continue; }
        if (!Array.isArray(others)) continue;
        // each episode's picture from the first addon that counts the same episodes in this season and has it
        const count = meta.videos.filter((v) => v && v.season === season).length;
        const same = others.filter((o) => o.counts.get(season) === count);
        for (const v of videos) { const o = same.find((x) => x.pics.has(v.id)); if (o) v.thumbnail = o.pics.get(v.id); }
      }
    },
    // one picture at each end of the season: an error is missing; one that takes over 10 s is checked
    // again the next time the series is shown
    check(key, videos) {
      this.seasons.set(key, "checking");
      const one = (url) => new Promise((done) => {
        if (typeof Image !== "function") { done(true); return; }
        const img = new Image();
        let over = false;
        const end = (ok) => { if (!over) { over = true; done(ok); } };
        img.onload = () => end(true);
        img.onerror = () => end(false);
        setTimeout(() => end(null), 10000);
        img.src = url;
      });
      const urls = [...new Set([videos[0].thumbnail, videos[videos.length - 1].thumbnail])];
      Promise.all(urls.map(one)).then((r) => {
        if (r.includes(false)) { this.seasons.set(key, "broken"); this.redraw(); }
        else if (r.includes(null)) this.seasons.delete(key);
        else this.seasons.set(key, "ok");
      });
    },
    // an addon that answers meta for series with this id
    serves(m, id) {
      if (typeof addonServes === "function") return addonServes(m, "meta", "series", id);
      if (!m || !Array.isArray(m.resources)) return false;
      const r = m.resources.find((x) => (typeof x === "string" ? x : x && x.name) === "meta");
      if (!r) return false;
      const isFull = typeof r === "object";
      const types = isFull ? (Array.isArray(r.types) ? r.types : []) : (Array.isArray(m.types) ? m.types : []);
      if (!types.includes("series")) return false;
      const prefixes = isFull ? r.idPrefixes : m.idPrefixes;
      return !Array.isArray(prefixes) || !prefixes.length || prefixes.some((p) => typeof p === "string" && String(id).startsWith(p));
    },
    // every other installed addon with this series (usually one: AIOMetadata), asked once per series
    fetchOthers(id, from) {
      this.others.set(id, "pending");
      (async () => {
        const found = [];
        try {
          const ctx = await core().getState("ctx");
          const addons = ctx && ctx.profile && Array.isArray(ctx.profile.addons) ? ctx.profile.addons : [];
          for (const a of addons) {
            const m = a && a.manifest;
            if (!m || veraAdultTitleMarked(m) || m.id === from || m.id === "com.linvo.cinemeta" || typeof a.transportUrl !== "string" || !this.serves(m, id)) continue;
            const url = metadataSource.url(a, "meta", "series", id); // (keeps the addon's query and configuration)
            if (!url) continue;
            const r = await fetch(url, { signal: AbortSignal.timeout(10000) }).catch(() => null);
            const j = r && r.ok ? await r.json().catch(() => null) : null;
            const videos = j && j.meta && !veraAdultTitleMarked(j.meta) && Array.isArray(j.meta.videos) ? j.meta.videos : [];
            const pics = new Map(), counts = new Map();
            for (const v of videos) {
              if (!v || typeof v.id !== "string") continue;
              counts.set(v.season, (counts.get(v.season) || 0) + 1);
              if (typeof v.thumbnail === "string" && /^https:\/\//.test(v.thumbnail) && !this.BAD.test(v.thumbnail)) pics.set(v.id, v.thumbnail);
            }
            if (pics.size) found.push({ pics, counts });
          }
        } catch (err) { log("episode pictures: another addon failed", err); }
        this.others.set(id, found);
        if (found.length) this.redraw();
      })();
    },
    // have the page (and the phone's and TV's own screens) read the series again
    redraw() {
      clearTimeout(this.timer);
      this.timer = setTimeout(() => {
        if (typeof window.onCoreEvent !== "function") return;
        try { window.onCoreEvent({ name: "NewState", args: ["meta_details", "player"] }); } catch (_) { /* the next state change */ }
      }, 200);
    },
  };
