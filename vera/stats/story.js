// The December story. Pure. STUB: Stream C writes it.
//
// createStatsStory(host, parts)
//   build(input, year) -> { year, ready, titles, slides } | null     as statsStory in contract.js; input as in summary.js
//     ready: at least STORY_MIN_WATCHES that year and today is between STORY_FROM and STORY_TO.
//     Its numbers are those of createStatsSummary's build for that year; only its longest streak is never more than the
//     days within the year.
export function createStatsStory(_host, _parts) {
  return {
    build(_input, _year) { return null; },
  };
}
