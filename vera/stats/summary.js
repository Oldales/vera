// The numbers on the Stats tab. Pure: no network, no store, no clock of its own. STUB: Stream C writes it.
//
// createStatsSummary(host, parts)
//   build(input) -> model | null        statsV3 in contract.js, without v, the state, story and genres' browse, which
//                                       vera/stats/api.js adds. null until it is written
//   dropped(input) -> model.dropped of every year together
//     A film: no line of it is finished, and its latest one ended more than GAVE_UP_MS ago (WatchDiarySpec, filmDropped).
//     A show: its latest line ended DROPPED_MS ago or longer, and it has fewer watched episodes than aired ones.
// input, shared with history.js and story.js:
//   lines        this viewer's lines, tombstones out, already filtered (Kids, hidden titles, statsHidden, 18+ off):
//                filtering happens before anything is counted. Only lines with a start, and for summary and story through
//                veraDiaryMerge.countOnce first; History shows every line
//   legacyDays   { "YYYY-MM-DD": seconds }, the old daily totals (statsShare) of all devices added up, of each device only the
//                days before its own cutover. Watched in Vera, so not estimated
//   legacy       [line], the old titles (legacyLines in import.js): one line for each title, with its seconds, not finished.
//                Kept apart from imports because they never add to a total: legacyDays has their time
//   imports      [line], the imported ones that no "vera" line covers (imported in import.js). Each is one film or episode
//   opinions     [{ id, type, name, opinion, opinionAt }] of the titles' own rows and of lines, clears too, filtered alike. So
//                one opinion is mostly in here twice, with one opinionAt
//   aired        { showId: episodes that came out at least DROPPED_MS ago }, no specials. A show that isn't in it isn't judged
//   series       (titleId) -> verdict | null, vera/stats/series-merge-client.js
//   now, year (a number or "all"), weekStart
//   What a Delete all covers isn't in any of these: store.js keeps such lines and opinions out, in server time, and who makes
//   legacyDays and legacy leaves out the days up to and with the day of deletedAt.
export function createStatsSummary(_host, _parts) {
  return {
    build(_input) { return null; },
    dropped(_input) { return []; },
  };
}
