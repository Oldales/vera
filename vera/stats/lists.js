// The lists behind a tap: an actor's titles you haven't seen, a decade's best films. STUB: Stream L writes it.
//
// createStatsLists(host, parts)
//   actorTitles({ id, name }, seen: Set<titleId>) -> Promise<{ items, noKey? }>
//     TMDB person credits as IMDb titles, at most TMDB_IDS_PER_LIST looked up. noKey: there is no TMDB key, so the page
//     hides the link. TMDB's adult: true credits are dropped while 18+ is off.
//   decadeTitles(decade, seen: Set<titleId>) -> Promise<{ items }>       from the catalog Worker
//   genreLink(genre) -> { type, genre } | null                           what Browse opens with
// items: [{ id, type, name, year }], not yet filtered for the viewer: vera/stats/api.js does that on every target.
export function createStatsLists(_host, _parts) {
  return {
    async actorTitles(_person, _seen) { return { items: [] }; },
    async decadeTitles(_decade, _seen) { return { items: [] }; },
    genreLink(_genre) { return null; },
  };
}
