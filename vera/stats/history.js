// The History tab: lines grouped by title and day, newest first. Pure.
//
// createStatsHistory(host, parts)
//   build(input, { before }) -> { rows, days, next } | null     HISTORY_ROWS at a time; input as in vera/stats/summary.js,
//                                                               and ratings: false for a viewer who can't have any
//     As statsHistory in contract.js; vera/stats/api.js adds the rest. next names the last row's place (its day, latest
//     start and id), not a number of rows, so an answer never repeats or skips a row because others came or went. A row
//     that moves itself can still be skipped: contract.js says when the page starts again. A row's id is the title's (the
//     merged show's for a split series, as the input has it), so phone.veraKeep can judge it; each line keeps its own id for
//     edits.
import { veraDiaryContract } from "./contract.js";
import { veraStatsCount } from "./summary.js";

export function createStatsHistory(_host, _parts) {
  const { labels, newest, inTime, groupBy } = veraStatsCount, { HISTORY_ROWS } = veraDiaryContract.NUMBERS;
  // A row's place: newest day first, then the latest start, then its id
  const inOrder = (a, b) => (a.day !== b.day ? (a.day < b.day ? 1 : -1) : b.latest - a.latest || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const placeOf = (text) => { const [day, latest, id] = JSON.parse(text); return { day, latest, id }; };
  const lineOf = ({ id, season = null, episode = null, start, end, seconds, finished }) => ({ id, season, episode, start, end, seconds, finished });

  return {
    build(input, { before } = {}) {
      const { lines, opinions, ratings = true } = input, label = labels(input), from = before ? placeOf(before) : null;
      const given = groupBy(opinions, (one) => one.id);
      const places = [...groupBy(lines, (line) => JSON.stringify([line.day, line.titleId])).values()]
        .map((own) => ({ day: own[0].day, id: own[0].titleId, latest: Math.max(...own.map((line) => line.start)), own: own.sort(inTime) }))
        .filter((place) => !from || inOrder(from, place) < 0).sort(inOrder);
      const page = places.slice(0, HISTORY_ROWS), last = page.at(-1);
      const rows = page.map(({ day, id, own }) => {
        const rated = ratings && id.startsWith("tt"), { type, name } = label(id);
        const opinion = rated && newest(own.filter((line) => line.opinion != null))?.opinion;
        return {
          id, type, name, day, seconds: own.reduce((total, line) => total + line.seconds, 0), ...(opinion && { opinion }),
          rating: rated ? newest(given.get(id) || [])?.opinion || "" : null, lines: own.map(lineOf),
        };
      });
      const days = Object.fromEntries(page.map(({ day }) => [day, 0]));
      for (const line of lines) if (line.day in days) days[line.day] += line.seconds;
      return { rows, days, next: places.length > page.length ? JSON.stringify([last.day, last.latest, last.id]) : "" };
    },
  };
}
