// The History tab: lines grouped by title and day, newest first. Pure. STUB: Stream C writes it.
//
// createStatsHistory(host, parts)
//   build(input, { page }) -> { rows, more } | null     HISTORY_ROWS a page; input as in vera/stats/summary.js
//     rows: [{ id, type, name, day, lines }]            DRAFT until the mockups are approved. id is the title's id (the
//     merged show's for a split series), so phone.veraKeep can judge the row; each line keeps its own id for edits.
export function createStatsHistory(_host, _parts) {
  return {
    build(_input, _options) { return null; },
  };
}
