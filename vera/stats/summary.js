// The numbers on the Stats tab. Pure: no network, no store, no clock of its own. STUB: Stream C writes it.
//
// createStatsSummary(host, parts)
//   build(input) -> model | null        null until it is written
//   dropped(input) -> [{ id, type, name, last }]
//     Films whose latest line gave up (unfinished, not resumed in GAVE_UP_MS) and that no line finished, and shows with
//     no line for DROPPED_MS and an unwatched episode that has been out that long too.
// input, shared with history.js and story.js:
//   lines        this viewer's lines, tombstones out, already filtered (Kids, hidden titles, statsHidden, 18+ off):
//                filtering happens before anything is counted
//   legacyDays   { "YYYY-MM-DD": seconds } per device, for days before that device's cutover only
//   aired        { showId: episodes that came out at least DROPPED_MS ago }
//   series       (titleId) -> verdict | null, vera/stats/series-merge-client.js
//   deletedAt    nothing dated before it counts
//   now, year, weekStart
// The model's shape follows statsV3 in contract.js, which is a DRAFT until the mockups are approved.
export function createStatsSummary(_host, _parts) {
  return {
    build(_input) { return null; },
    dropped(_input) { return []; },
  };
}
