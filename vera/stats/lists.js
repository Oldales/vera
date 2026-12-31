// The lists behind a tap: a decade's best films, a genre in Browse. An actor or director opens the app's own person
// screen instead.
//
// createStatsLists(host, parts)
//   decadeTitles(decade, seen: Set<titleId>) -> Promise<{ items } | null>     from the catalog Worker; null: it failed
//   genreLink(genre) -> { type, genre } | null                                what Browse opens with (genres' browse)
// items: [{ id, type, name, year?, adult? }], best rated first, none of seen, not yet filtered for the viewer: vera/stats/api.js
// does that on every target. adult: the catalog says 18+.
export function createStatsLists(host, _parts) {
  const ITEMS = 40, PAGES = 3, PAGE = 60;
  const TV_ONLY = [10759, 10762, 10763, 10764, 10765, 10766, 10767, 10768];
  const plain = (name) => String(name || "").toLowerCase().replace("science fiction", "sci-fi").replace(/[^a-z]+/g, " ").trim();

  return {
    async decadeTitles(decade, seen) {
      const start = Number(decade), search = host.search(), items = new Map();
      if (!Number.isInteger(start) || start % 10) return null;
      for (let page = 1; page <= PAGES && items.size < ITEMS; page++) {
        let answer = null;
        try {
          answer = await host.catalog().browsePage({ type: "movie", sort: "rated", decades: [start], genres: {} }, page,
            { kidsAge: search.viewerKidsAge(), isKids: search.isKidsViewer(), limit: PAGE });
        } catch (error) { host.log("diary: a decade's films:", error?.name); }
        // (what came before a page that fails is still a list)
        if (!answer) return items.size ? { items: [...items.values()].slice(0, ITEMS) } : null;
        for (const row of answer.rows) {
          const id = row?._imdbId, year = Number(String(row?.release_date || "").slice(0, 4));
          if (id && row.title && !seen.has(id) && !items.has(id)) items.set(id, { id, type: "movie", name: row.title, ...(year && { year }), ...(row.adult && { adult: true }) });
        }
        if (!answer.more) break;
      }
      return { items: [...items.values()].slice(0, ITEMS) };
    },
    genreLink(genre) {
      const wanted = plain(genre);
      if (!wanted) return null;
      // (without a TMDB key Browse goes by the addons' own names)
      if (!host.tmdbKey()) return { type: "all", genre: String(genre) };
      const id = Object.entries(host.genreNames()).find(([, name]) => plain(name) === wanted)?.[0];
      return id ? { type: TV_ONLY.includes(Number(id)) ? "series" : "all", genre: id } : null;
    },
  };
}
