// The numbers on the Stats tab. Pure: no network, no store, no clock of its own. STUB: Stream C writes it.
//
// createStatsSummary(host, parts)
//   build(input) -> model | null        statsV3 in contract.js, without v, the state, story and genres' browse, which
//                                       vera/stats/api.js adds. null until it is written
//   dropped(input) -> model.dropped of every year together
//     A film: no line and no import of it is finished, covered or not, and its latest line ended more than GAVE_UP_MS ago
//     (WatchDiarySpec, filmDropped).
//     A show: its latest line ended DROPPED_MS ago or longer, and it has fewer watched episodes than aired ones. Watched:
//     the different ones (contract.js, episodes) that a line or an import finished, covered or not, but no specials (season
//     0), as aired has none. A split's episode that the merged show doesn't have counts: at worst a show isn't called dropped.
// input, shared with history.js and story.js. api.js puts every row through shown (series-merge.js) first, so the rows of a
// split series have the merged show's id, name and episodes already, and no build looks for splits itself:
//   lines        this viewer's lines, tombstones out, already filtered (Kids, hidden titles, statsHidden, 18+ off):
//                filtering happens before anything is counted. Only lines with a start, and for summary and story through
//                veraDiaryMerge.countOnce, after shown; History shows every line
//   legacyDays   { "YYYY-MM-DD": seconds }, the old daily totals (statsShare) of all devices added up, of each device only the
//                days before its own cutover. Watched in Vera, so not estimated
//   legacy       [line], the old titles (legacyLines in import.js): one line for each title, with its seconds, not finished.
//                Kept apart from imports because they never add to a total: legacyDays has their time
//   imports      [line], the imported ones that no "vera" line covers (imported in import.js). Each is one film or episode
//   covered      [line], the imported ones that a "vera" line does cover. Only dropped and the labels look at them: they add
//                no time and no count anywhere
//   opinions     [{ id, type, name, opinion, opinionAt, adult }] of the titles' own rows and of lines, clears too, filtered
//                alike: adult is the class of the row it is on. So one opinion is mostly in here twice, with one opinionAt
//   aired        { showId: episodes that came out at least DROPPED_MS ago }, no specials, of a merged show all of them. A show
//                that isn't in it isn't judged
//   now, year (a number or "all"), weekStart
//   What a Delete all covers isn't in any of these: store.js keeps such lines and opinions out, in server time, and who makes
//   legacyDays and legacy leaves out the days up to and with the day of deletedAt.
// Labels: the lines of one title can differ (another addon, a lookup that failed). name, year, genres, cast and directors
// come each from the newest row of the title that has it, in any year: its lines by start, then an import (covered or not),
// then an old title. Missing, "" and [] are not having it. An opinion's name is only for a title without any of those.
export function createStatsSummary(_host, _parts) {
  return {
    build(_input) { return null; },
    dropped(_input) { return []; },
  };
}
