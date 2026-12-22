// The lists behind a tap: a decade's best films, a genre in Browse. An actor or director opens the app's own person
// screen instead. STUB: Stream L writes it.
//
// createStatsLists(host, parts)
//   decadeTitles(decade, seen: Set<titleId>) -> Promise<{ items } | null>     from the catalog Worker; null: it failed
//   genreLink(genre) -> { type, genre } | null                                what Browse opens with (genres' browse)
// items: [{ id, type, name, year }], best rated first, none of seen, not yet filtered for the viewer: vera/stats/api.js does
// that on every target.
export function createStatsLists(_host, _parts) {
  return {
    async decadeTitles(_decade, _seen) { return { items: [] }; },
    genreLink(_genre) { return null; },
  };
}
