// The numbers on the Stats tab. Pure: no network, no store, no clock of its own.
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
//   legacy       [line], the old titles (legacyLines in import.js): one line for each title, with its seconds, not finished, and
//                years { 2026: seconds } when it is known: a year's page has those of that year.
//                Kept apart from imports because they never add to a total: legacyDays has their time
//   imports      [line], the imported ones that no "vera" line covers (imported in import.js). Each is one film or episode, with
//                years like an old title's when the library says when: a year's page counts those
//   covered      [line], the imported ones that a "vera" line does cover, with years too. In "all" only dropped and the labels
//                look at them. A year counts one when its line is of another year, so a film played again stays where it was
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
// One genre has one name, whatever the addon called it: "Science Fiction" is "Sci-Fi", and TMDB's pairs for shows are both.
import { veraDiaryContract } from "./contract.js";

// What the three builds share.
//   dayOf(ms) -> "YYYY-MM-DD" on this device's clock
//   byTitle(a, b)                       equal ones in a list: by name as plain text, then by id
//   inTime(a, b)                        lines, oldest first (WatchDiarySpec, Line)
//   labels(input) -> (id) -> { type, name, year?, genres?, cast?, directors? }
//   newest(opinions) -> opinion | null  of one title. Of one stamp a clear first, then a like
//   count(input) -> { model, extra }    extra: what the story shows and the Stats tab doesn't:
//                                       { lines, binge, opinions, title, label }
export const veraStatsCount = (() => {
  const { GAVE_UP_MS, DROPPED_MS } = veraDiaryContract.NUMBERS, { videoOf } = veraDiaryContract;
  const DAY = 86400000, HOUR = 3600, STREAK_SECONDS = 60, CHART_DAYS = 30, BINGE_GAP_MS = 30 * 60000, BINGE = 3;
  const PEOPLE = 3, GENRES = 5;

  const two = (n) => String(n).padStart(2, "0");
  const dayOf = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`; };
  // A day as a number and back, in UTC, where every day has 24 hours
  const dayNumber = (day) => { const [y, m, d] = day.split("-").map(Number); return Date.UTC(y, m - 1, d) / DAY; };
  const dayAt = (number) => new Date(number * DAY).toISOString().slice(0, 10);
  const yearOf = (day) => Number(day.slice(0, 4));
  const text = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  const byTitle = (a, b) => text(a.name, b.name) || text(a.id, b.id);
  const inTime = (a, b) => a.start - b.start || a.end - b.end || a.seconds - b.seconds || text(a.id, b.id);
  const latest = (lines) => lines.reduce((a, b) => (inTime(a, b) < 0 ? b : a));
  const isFilm = (one) => one.type === "movie";
  const sum = (list, of) => list.reduce((total, one) => total + of(one), 0);
  const groupBy = (list, keyOf) => {
    const groups = new Map();
    for (const one of list) {
      const key = keyOf(one);
      if (groups.has(key)) groups.get(key).push(one);
      else groups.set(key, [one]);
    }
    return groups;
  };

  // ---- Titles and opinions ----

  const LABELS = ["name", "year", "genres", "cast", "directors"];
  const GENRE_NAMES = new Map([
    ["Science Fiction", ["Sci-Fi"]], ["Sci-Fi & Fantasy", ["Sci-Fi", "Fantasy"]], ["Action & Adventure", ["Action", "Adventure"]], ["War & Politics", ["War", "Politics"]],
  ]);
  const labels = ({ lines, imports, covered, legacy, opinions }) => {
    const known = new Map();
    const has = (value) => (Array.isArray(value) ? value.length > 0 : !!value);
    const read = (rows, keys) => {
      for (const row of rows) {
        const id = row.titleId || row.id;
        if (!known.has(id)) known.set(id, { type: row.type, name: "" });
        const label = known.get(id);
        for (const key of keys) if (!has(label[key]) && has(row[key])) label[key] = row[key];
      }
    };
    const written = (a, b) => b.editedAt - a.editedAt || text(a.id, b.id);
    read([...lines].sort((a, b) => inTime(b, a)), LABELS);
    read([...imports, ...covered].sort(written), LABELS);
    read([...legacy].sort(written), LABELS);
    read([...opinions].sort((a, b) => b.opinionAt - a.opinionAt || text(a.name, b.name)), ["name"]);
    for (const label of known.values()) if (label.genres) label.genres = [...new Set(label.genres.flatMap((name) => GENRE_NAMES.get(name) || [name]))];
    return (id) => known.get(id);
  };

  const RANK = ["", "like", "dislike"];
  const newest = (opinions) => [...opinions].sort((a, b) => b.opinionAt - a.opinionAt || RANK.indexOf(a.opinion) - RANK.indexOf(b.opinion))[0] || null;

  // ---- Days ----

  /** Days that follow each other: [[day number]], oldest first. */
  const runsOf = (days) => {
    const runs = [];
    for (const day of [...days].filter(([, seconds]) => seconds >= STREAK_SECONDS).map(([key]) => dayNumber(key)).sort((a, b) => a - b)) {
      if (runs.at(-1)?.at(-1) === day - 1) runs.at(-1).push(day);
      else runs.push([day]);
    }
    return runs;
  };
  const chartOf = (everyDay, days, today) => {
    if (!today) {
      const months = Array(12).fill(0);
      for (const [day, seconds] of days) months[Number(day.slice(5, 7)) - 1] += seconds;
      return { months };
    }
    return {
      days: Array.from({ length: CHART_DAYS }, (_, i) => {
        const day = dayAt(dayNumber(today) - CHART_DAYS + 1 + i);
        return { day, seconds: everyDay.get(day) || 0, before: everyDay.get(`${yearOf(day) - 1}${day.slice(4)}`) || 0 };
      }),
    };
  };

  // ---- Habits ----

  /** A line's seconds, each under its hour of the clock, as if it was never paused. */
  const addHours = (hours, line) => {
    let at = Math.floor(line.start / 1000) * 1000, left = line.seconds;
    while (left > 0) {
      const clock = new Date(at), part = Math.min(left, HOUR - clock.getMinutes() * 60 - clock.getSeconds());
      hours[clock.getHours()] += part;
      left -= part;
      at += part * 1000;
    }
  };

  const bingeOf = (lines) => {
    const all = [];
    for (const own of groupBy(lines.filter((line) => !isFilm(line)), (line) => JSON.stringify([line.day, line.titleId])).values()) {
      const runs = [];
      let end = 0;
      for (const line of own.sort(inTime)) {
        const goesOn = runs.length > 0 && line.start - end < BINGE_GAP_MS;
        if (goesOn) runs.at(-1).push(line);
        else runs.push([line]);
        end = goesOn ? Math.max(end, line.end) : line.end;
      }
      all.push(...runs);
    }
    const binges = all.map((run) => {
      const videos = run.map(videoOf);
      return {
        id: run[0].titleId, day: run[0].day, start: run[0].start, end: Math.max(...run.map((line) => line.end)), seconds: sum(run, (line) => line.seconds),
        episodes: run.filter((_, i) => videos.indexOf(videos[i]) === i).map(({ season = null, episode = null, start }) => ({ season, episode, start })),
      };
    });
    return binges.filter((one) => one.episodes.length >= BINGE)
      .sort((a, b) => b.episodes.length - a.episodes.length || a.start - b.start || text(a.id, b.id))[0] || null;
  };

  /** Films and shows that were left, in every year (WatchDiarySpec, filmDropped and showDropped). */
  const droppedOf = ({ lines, imports, covered, aired, now }, title) => {
    const before = groupBy([...imports, ...covered], (line) => line.titleId), out = [];
    for (const [id, own] of groupBy(lines, (line) => line.titleId)) {
      const last = latest(own), finished = [...own, ...(before.get(id) || [])].filter((line) => line.finished);
      const drop = (rest) => out.push({ at: last.start, title: { ...title(id), last: last.day, ...rest } });
      if (isFilm(last)) {
        if (!finished.length && last.end + GAVE_UP_MS < now) drop({ seconds: last.seconds });
        continue;
      }
      const watched = new Set(finished.filter((line) => line.season !== 0).map(videoOf)).size;
      if (own.every((line) => line.end + DROPPED_MS <= now) && watched < (aired[id] || 0)) drop({ watched, aired: aired[id] });
    }
    return out.sort((a, b) => b.at - a.at || byTitle(a.title, b.title)).map((one) => one.title);
  };

  // ---- The lists ----

  const topTitles = (lines, imports, legacy, title) => {
    const titles = new Map();
    const of = (id) => {
      if (!titles.has(id)) titles.set(id, { ...title(id), count: 0, seconds: 0 });
      return titles.get(id);
    };
    for (const line of lines) {
      of(line.titleId).seconds += line.seconds;
      if (line.finished) of(line.titleId).count++;
    }
    let estimated = 0;
    const [imported, old] = [imports, legacy].map((rows) => groupBy(rows, (row) => row.titleId));
    for (const id of new Set([...imported.keys(), ...old.keys()])) {
      const [more, had] = [imported, old].map((rows) => sum(rows.get(id) || [], (row) => row.seconds)), top = of(id);
      top.seconds += Math.max(more, had);
      top.count += (imported.get(id) || []).filter((row) => row.finished).length;
      top.estimated = true;
      estimated += Math.max(0, more - had); // (all_time_adds_only_what_is_missing)
    }
    return { titles: [...titles.values()].sort((a, b) => b.seconds - a.seconds || byTitle(a, b)), estimated };
  };

  /** The names under one label, each with all the time of its titles. */
  const named = (titles, label, key) => {
    const names = groupBy(titles.flatMap((top) => [...new Set(label(top.id)[key] || [])].map((name) => ({ name, top }))), (one) => one.name);
    return [...names].map(([name, own]) => ({
      name, seconds: sum(own, ({ top }) => top.seconds), titles: own.map(({ top }) => top.id), ...(own.some(({ top }) => top.estimated) && { estimated: true }),
    }));
  };
  const byTime = (a, b) => b.seconds - a.seconds || text(a.name, b.name);

  const count = (input) => {
    const { lines, legacyDays, imports, covered, legacy, opinions, now, year, weekStart } = input;
    const today = dayOf(now), thisYear = yearOf(today), all = year === "all", goesOn = all || year === thisYear;
    const inYear = (day) => all || yearOf(day) === year;
    const label = labels(input), title = (id) => ({ id, type: label(id).type, name: label(id).name });
    const mine = lines.filter((line) => inYear(line.day));

    const everyDay = new Map();
    for (const [day, seconds] of [...Object.entries(legacyDays), ...lines.map((line) => [line.day, line.seconds])]) {
      if (seconds > 0) everyDay.set(day, (everyDay.get(day) || 0) + seconds);
    }
    const daysKnown = [...new Set([...everyDay.keys(), ...lines.map((line) => line.day)])].sort();
    const days = new Map([...everyDay].filter(([day]) => inYear(day)).sort(([a], [b]) => text(a, b)));
    const thatYear = (rows) => rows.filter((row) => row.years?.[year] > 0).map((row) => ({ ...row, seconds: row.years[year] }));
    const own = new Set(mine.flatMap((line) => [line.titleId, JSON.stringify([line.titleId, videoOf(line)])]));
    const without = (row) => !own.has(row.videoId || row.episode != null ? JSON.stringify([row.titleId, videoOf(row)]) : row.titleId);
    const { titles, estimated } = all ? topTitles(mine, imports, legacy, title)
      : topTitles(mine, thatYear([...imports, ...covered.filter(without)]), thatYear(legacy), title);
    const [films, shows] = [titles.filter(isFilm), titles.filter((top) => !isFilm(top))];

    const runs = runsOf(days), current = runsOf(everyDay).find((run) => run.includes(dayNumber(today)) || run.at(-1) === dayNumber(today) - 1);
    const streak = goesOn && current ? current.filter((day) => day <= dayNumber(today)).length : 0;
    const totals = {
      seconds: sum([...days.values()], (seconds) => seconds) + estimated, ...(estimated > 0 && { estimatedSeconds: estimated }),
      films: sum(films, (top) => top.count), episodes: sum(shows, (top) => top.count),
      ...(goesOn && { streak }), longestStreak: Math.max(streak, ...runs.map((run) => run.length)),
    };

    const given = groupBy(opinions, (one) => one.id);
    const liked = [...given.values()].map((own) => newest(own.filter((one) => inYear(dayOf(one.opinionAt))))).filter((one) => one?.opinion === "like")
      .map((one) => ({ at: one.opinionAt, title: title(one.id) })).sort((a, b) => b.at - a.at || byTitle(a.title, b.title)).map((one) => one.title);

    const peopleOf = (key) => named(titles, label, key).sort((a, b) => b.titles.length - a.titles.length || byTime(a, b)).slice(0, PEOPLE);
    const decadeOf = (top) => Math.floor((label(top.id).year || 0) / 10) * 10;
    const byDecade = groupBy(films.filter(decadeOf), decadeOf);

    const hours = Array(24).fill(0), weekdays = Array(7).fill(0), binge = bingeOf(mine);
    for (const line of mine) {
      addHours(hours, line);
      weekdays[(dayNumber(line.day) + 11 - weekStart) % 7] += line.seconds; // (day 0 was a Thursday)
    }
    const again = [...groupBy(lines.filter((line) => isFilm(line) && line.finished), (line) => line.titleId)]
      .filter(([, own]) => own.length > 1 && inYear(latest(own).day)).map(([id, own]) => ({ at: latest(own).start, title: title(id) }))
      .sort((a, b) => a.at - b.at || byTitle(a.title, b.title)).map((one) => one.title.id);

    return {
      model: {
        year, years: [...new Set([thisYear, ...daysKnown.map(yearOf)])].sort((a, b) => b - a), since: daysKnown[0] || "",
        totals, chart: chartOf(everyDay, days, goesOn && today), topTitles: titles, liked,
        people: { actors: peopleOf("cast"), directors: peopleOf("directors") },
        genres: named(titles, label, "genres").sort(byTime).slice(0, GENRES).map(({ name, seconds }) => ({ name, seconds })),
        decades: [...byDecade].map(([decade, own]) => ({ decade, films: own.length })).sort((a, b) => a.decade - b.decade),
        habits: { hours, weekdays, ...(binge && { binge: { id: binge.id, day: binge.day, episodes: binge.episodes.length, seconds: binge.seconds } }), again },
        dropped: droppedOf(input, title).filter((one) => inYear(one.last)),
      },
      extra: { lines: mine, binge, opinions: given, title, label },
    };
  };
  return Object.freeze({ dayOf, byTitle, inTime, groupBy, labels, newest, count });
})();

export function createStatsSummary(_host, _parts) {
  return {
    build(input) { return veraStatsCount.count(input).model; },
    dropped(input) { return veraStatsCount.count({ ...input, year: "all" }).model.dropped; },
  };
}
