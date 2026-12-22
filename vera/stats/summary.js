// The numbers on the Stats tab. Pure: no network, no store, no clock of its own. STUB: Stream C writes it.
//
// createStatsSummary(host, parts)
//   build(input) -> model | null        statsV3 in contract.js, without v, the state, story and genres' browse, which
//                                       vera/stats/api.js adds. null until it is written
//   dropped(input) -> model.dropped of every year together
//     Films whose latest line gave up (unfinished, not resumed in GAVE_UP_MS) and that no line finished, and shows with
//     no line for DROPPED_MS and an unwatched episode that has been out that long too.
// input, shared with history.js and story.js:
//   lines        this viewer's lines, tombstones out, already filtered (Kids, hidden titles, statsHidden, 18+ off):
//                filtering happens before anything is counted
//   legacyDays   { "YYYY-MM-DD": seconds } per device, for days before that device's cutover only
//   imports      [line], the estimated lines that still count: an import that no "vera" line covers, and the old totals
//   opinions     [{ id, type, name, opinion, opinionAt }] of the titles' own rows and of lines, clears too, filtered alike
//   aired        { showId: episodes that came out at least DROPPED_MS ago }. A show that isn't in it isn't judged
//   series       (titleId) -> verdict | null, vera/stats/series-merge-client.js
//   deletedAt    nothing dated before it counts
//   now, year (a number or "all"), weekStart
export function createStatsSummary(_host, _parts) {
  return {
    build(_input) { return null; },
    dropped(_input) { return []; },
  };
}
