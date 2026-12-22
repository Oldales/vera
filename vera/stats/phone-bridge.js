      // Your stats, for the app's own screen (null when Watch stats is off). Vera: [opts] from the Android app
      // ({ v: 2, weekStart: 0 Sunday … 6 }): Watch stats off is { off: true }, so the screen can tell it from a
      // call that failed (the iPhone app, which passes nothing, still gets null)
      stats(opts) {
        const v2 = !!(opts && opts.v >= 2);
        if (!settings.watchStats) return v2 ? { off: true } : null;
        stats.flush();
        const x = stats.summary(v2 ? { weekStart: opts.weekStart } : undefined);
        return {
          year: x.year,
          since: stats.all().since || Date.now(),
          total: x.total,
          tiles: x.tiles.map(([label, sec], i) => ({ label: i === 3 ? "This year" : String(label), sec })),
          watched: x.watched,
          streak: x.streak,
          days: x.bars.map((b) => ({ day: dayKey(b.day), sec: b.sec })),
          top: x.top.map((t) => ({ id: t.id, name: t.n || "Untitled", type: t.type, poster: t.p && /^https:/.test(t.p) ? t.p : null, sec: t.ys })),
          genres: x.genres.map(([name, sec]) => ({ name, sec })),
          hour: x.hourPeak ? Number(x.hourPeak[0]) : null,
          day: x.dayPeak ? x.dayPeak[0] : null,
          movies: x.movies,
          series: x.series,
        };
      },
      // Vera: the diary's answers and edits, one line each (vera/stats/api.js, on every target)
      statsV3: (opts) => veraStats.statsV3(opts),
      statsHistory: (opts) => veraStats.statsHistory(opts),
      statsStory: (opts) => veraStats.statsStory(opts),
      statsActorTitles: (opts) => veraStats.statsActorTitles(opts),
      statsDecadeTitles: (opts) => veraStats.statsDecadeTitles(opts),
      statsDeleteLine: (opts) => veraStats.statsDeleteLine(opts),
      statsSetOpinion: (opts) => veraStats.statsSetOpinion(opts),
      statsHide: (opts) => veraStats.statsHide(opts),
      statsDeleteAll: () => veraStats.statsDeleteAll(),
      statsRemoveImport: () => veraStats.statsRemoveImport(),
