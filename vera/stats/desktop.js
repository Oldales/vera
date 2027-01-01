  const statsPanel = typeof __VERA_TARGET__ === "undefined" || __VERA_TARGET__ !== "mobile" ? {
    el: null,

    open() {
      stats.flush();
      if (!stats.data) stats.load();
      ensureExtrasStyle();
      this.close();
      const el = document.createElement("div");
      el.className = "dxe-modal";
      el.innerHTML = `<div class="dxe-sheet is-wide" role="dialog" aria-label="Your stats">${this.html()}</div>`;
      for (const type of ["keydown", "keyup", "keypress"]) el.addEventListener(type, (e) => {
        e.stopPropagation();
        if (e.type === "keydown" && e.key === "Escape") this.close();
      });
      el.addEventListener("click", (e) => {
        if (e.target === el || e.target.closest("[data-act=close]")) this.close();
        if (e.target.closest("[data-act=who]")) {
          this.close();
          whoIsWatching.open();
        }
        if (e.target.closest("[data-act=year]")) this.saveYear();
      });
      document.body.append(el);
      this.el = el;
    },

    // Your year as a picture to share. Saved to this device only: nothing is uploaded.
    yearFacts(year) {
      const d = stats.all(); // Vera: every device's (17b)
      const titles = Object.values(d.titles).map((t) => ({ n: t.n || "", s: (t.y && t.y[year]) || 0 })).filter((t) => t.s > 0 && t.n).sort((a, b) => b.s - a.s);
      const genre = Object.entries(d.genres).map(([g, y]) => [g, y[year] || 0]).filter(([, s]) => s > 0).sort((a, b) => b[1] - a[1])[0];
      return { total: stats.sumDays(`${year}-01-01`, `${year}-12-31`), top: titles.slice(0, 5), genre: genre ? genre[0] : "", best: stats.streaks().best };
    },

    saveYear() {
      const year = String(new Date().getFullYear());
      const f = this.yearFacts(year);
      const c = document.createElement("canvas");
      c.width = 1080;
      c.height = 1350;
      const g = c.getContext("2d");
      const accent = getComputedStyle(document.documentElement).getPropertyValue("--dx-accent").trim() || "#e50914";
      g.fillStyle = "#0b0b0e";
      g.fillRect(0, 0, 1080, 1350);
      const glow = g.createRadialGradient(900, 120, 40, 900, 120, 900);
      glow.addColorStop(0, accent);
      glow.addColorStop(1, "rgba(11,11,14,0)");
      g.globalAlpha = 0.45;
      g.fillStyle = glow;
      g.fillRect(0, 0, 1080, 1350);
      g.globalAlpha = 1;
      const text = (value, x, y, font, colour = "#fff") => {
        g.font = `${font} Inter, system-ui, sans-serif`;
        g.fillStyle = colour;
        let s = String(value);
        while (g.measureText(s).width > 930 && s.length > 4) s = `${s.slice(0, -2).trimEnd()}…`;
        g.fillText(s, x, y);
      };
      text("Vera", 80, 120, "800 44px");
      text(`My ${year}`, 80, 240, "800 96px");
      text(hoursText(f.total), 80, 420, "800 124px", accent);
      text("watched", 80, 480, "500 40px", "rgba(255,255,255,.7)");
      text("Most watched", 80, 610, "700 34px", "rgba(255,255,255,.6)");
      f.top.forEach((t, i) => text(`${i + 1}. ${t.n}`, 80, 680 + i * 66, "700 44px"));
      text(f.genre ? `Top genre: ${f.genre}` : "", 80, 1110, "600 40px");
      text(`Longest streak: ${f.best} day${f.best === 1 ? "" : "s"}`, 80, 1170, "600 40px");
      const link = document.createElement("a");
      link.download = `dxbi-${year}.png`;
      link.href = c.toDataURL("image/png");
      link.click();
    },

    close() {
      if (this.el) this.el.remove();
      this.el = null;
    },

    html() {
      const { year, tiles, streak, bars, top, genres, hourPeak, dayPeak, movies, series, total } = stats.summary();
      let peak = 1;
      for (const b of bars) peak = Math.max(peak, b.sec);
      const barsHtml = bars.map((b) => `<i style="height:${Math.max(3, Math.round((b.sec / peak) * 100))}%" title="${b.day.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" })}: ${hoursText(b.sec)}"${b.sec ? "" : ' class="is-zero"'}></i>`).join("");
      const genreTotal = genres.reduce((s, [, v]) => s + v, 0) || 1;
      const viewer = viewers.current();
      const since = new Date(stats.all().since || Date.now()).toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric" });

      return `
        <div class="dxe-head">
          <b>Your stats<small>${esc(viewer.name)} · counted by Vera since ${esc(since)} · ${hoursText(total)} in total</small></b>
          ${viewers.list().list.length > 1 ? '<button class="dxe-btn" data-act="who">Switch viewer</button>' : ""}
          ${IN_TV || tiles[3][1] < 60 ? "" : '<button class="dxe-btn" data-act="year">Save my year</button>'}
          <button class="dxe-btn" data-act="close">Close</button>
        </div>
        <div class="dxe-stats">
          <div class="dxe-tiles">${tiles.map(([label, sec]) => `<div class="dxe-tile"><span>${esc(label)}</span><b>${hoursText(sec)}</b></div>`).join("")}
            <div class="dxe-tile"><span>Streak</span><b>${streak.current} day${streak.current === 1 ? "" : "s"}</b><small>best ${streak.best}</small></div>
          </div>
          <div class="dxe-section"><div class="dxe-label">Last 30 days</div><div class="dxe-bars">${barsHtml}</div></div>
          <div class="dxe-cols">
            <div class="dxe-section"><div class="dxe-label">Most watched in ${year}</div>
              ${top.length ? `<div class="dxe-top">${top.map((t, i) => `
                <div class="dxe-top-row"><span class="dxe-num">${i + 1}</span>${t.p && /^https:/.test(t.p) ? `<img src="${esc(t.p)}" alt="" loading="lazy">` : '<div class="dxe-ph"></div>'}<div class="dxe-name">${esc(t.n || "Untitled")}<span>${t.type === "series" ? "Series" : "Film"} · ${hoursText(t.ys)}</span></div></div>`).join("")}</div>` : '<p class="dxe-empty">Nothing yet this year. Start watching and it shows up here.</p>'}
            </div>
            <div class="dxe-section"><div class="dxe-label">Top genres in ${year}</div>
              ${genres.length ? `<div class="dxe-genres">${genres.map(([g, s]) => `<div class="dxe-genre"><span>${esc(g)}</span><i><b style="width:${Math.round((s / genreTotal) * 100)}%"></b></i><em>${Math.round((s / genreTotal) * 100)}%</em></div>`).join("")}</div>` : '<p class="dxe-empty">Genres appear once you\'ve watched a few titles.</p>'}
              <div class="dxe-label" style="margin-top:1.2rem">Habits</div>
              <div class="dxe-facts">
                <div><span>Favourite time</span><b>${hourPeak ? `${String(hourPeak[0]).padStart(2, "0")}:00–${String((+hourPeak[0] + 1) % 24).padStart(2, "0")}:00` : "–"}</b></div>
                <div><span>Busiest day</span><b>${dayPeak ? esc(dayPeak[0]) : "–"}</b></div>
                <div><span>In your Stremio library</span><b>${movies} film${movies === 1 ? "" : "s"} · ${series} series</b></div>
              </div>
            </div>
          </div>
          <p class="dxe-note">Stats are kept per viewer, and sync with your other devices while sync is on. Only time spent actually playing counts.</p>
        </div>`;
    },
  } : { close() {} };
