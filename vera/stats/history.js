// The History tab: lines grouped by title and day, newest first. Pure. STUB: Stream C writes it.
//
// createStatsHistory(host, parts)
//   build(input, { before }) -> { rows, days, next } | null     HISTORY_ROWS at a time; input as in vera/stats/summary.js,
//                                                               and ratings: false for a viewer who can't have any
//     As statsHistory in contract.js; vera/stats/api.js adds the rest. next names the last row's place (its day, latest
//     start and id), not a number of rows, so an answer never repeats or skips a row because others came or went. A row
//     that moves itself can still be skipped: contract.js says when the page starts again. A row's id is the title's (the
//     merged show's for a split series, as the input has it), so phone.veraKeep can judge it; each line keeps its own id for
//     edits.
export function createStatsHistory(_host, _parts) {
  return {
    build(_input, _options) { return null; },
  };
}
