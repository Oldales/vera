// The December story. Pure.
//
// createStatsStory(host, parts)
//   build(input, year) -> { year, ready, titles, plays, slides } | null     as statsStory in contract.js; input as in summary.js
//     ready: at least STORY_MIN_WATCHES that year and today is between STORY_FROM and STORY_TO.
//     Its numbers are those of createStatsSummary's build for that year, without what is from before the diary: the slides
//     are made of plays, and that has none.
import { veraDiaryContract } from "./contract.js";
import { veraStatsCount } from "./summary.js";

export function createStatsStory(_host, _parts) {
  const { dayOf, byTitle, newest, inTime, groupBy, count } = veraStatsCount;
  const { STORY_MIN_WATCHES, STORY_FROM, STORY_TO } = veraDiaryContract.NUMBERS;
  const ACTOR_TITLES = 5, DIRECTOR_TITLES = 8, HOUR = 60, DAY = 24 * HOUR, NIGHT_OVER = 5 * HOUR;
  // Fewer than these, and the slide says nothing about the year
  const LEAST = { filmNights: 5, actor: 2, director: 3, left: 2, old: 2 };

  /** The last change of one title's opinion in the year, [was, became], or null (WatchDiarySpec, turns). */
  const changeOf = (own, year) => {
    const inYear = (one) => dayOf(one.opinionAt).startsWith(`${year}-`);
    if (newest(own.filter(inYear))?.opinion === "") return null;
    const turns = own.filter((one) => one.opinion).sort((a, b) => a.opinionAt - b.opinionAt).filter((one, i, list) => !i || list[i - 1].opinion !== one.opinion);
    return turns.map((one, i) => [turns[i - 1], one]).filter(([was, became]) => was && inYear(became)).at(-1) || null;
  };
  const changedSlide = ({ opinions, title }, year) => {
    const [last] = [...opinions].map(([id, own]) => ({ title: title(id), change: changeOf(own, year) })).filter((one) => one.change)
      .sort((a, b) => b.change[1].opinionAt - a.change[1].opinionAt || byTitle(a.title, b.title));
    return last && { kind: "changed", id: last.title.id, opinions: last.change.map(({ opinion, opinionAt }) => ({ day: dayOf(opinionAt), opinion })) };
  };

  const minuteOf = (ms) => { const at = new Date(ms); return at.getHours() * HOUR + at.getMinutes(); };
  const weekdayOf = (day) => (new Date(`${day}T12:00:00Z`).getUTCDay() + 6) % 7;
  /** The first of the longest. */
  const most = (list, of) => list.reduce((best, one) => (best === undefined || of(one) > of(best) ? one : best), undefined);

  const weekSlide = (films) => {
    if (films.length < LEAST.filmNights) return null;
    const days = Array.from({ length: 7 }, (_, weekday) => films.filter((line) => weekdayOf(line.day) === weekday));
    const best = most(days, (own) => own.length), odd = films.filter((line) => !best.includes(line));
    return {
      kind: "week", weekday: days.indexOf(best), films: best.length, of: films.length,
      ...(odd.length === 1 && { odd: { id: odd[0].titleId, weekday: weekdayOf(odd[0].day) } }),
    };
  };
  const clockSlide = (lines) => {
    const hours = Array(24).fill(0);
    for (const line of lines) hours[Math.floor(minuteOf(line.start) / HOUR)]++;
    // (a night goes on until five in the morning)
    const late = most(lines, (line) => (minuteOf(line.end) - NIGHT_OVER + DAY) % DAY);
    return { kind: "clock", hour: hours.indexOf(Math.max(...hours)), latest: { id: late.titleId, end: late.end } };
  };
  // (of one year the film that was played last)
  const oldestSlide = (films, label, year) => {
    const known = [...new Set(films.map((line) => line.titleId).reverse())].map((id) => ({ id, year: label(id).year })).filter((one) => one.year > 0);
    const oldest = most(known, (one) => -one.year);
    return known.length > 1 && year - oldest.year >= LEAST.old ? { kind: "oldest", id: oldest.id, year: oldest.year } : null;
  };
  const leftSlide = (dropped) => {
    const show = most(dropped.filter((one) => one.watched >= LEAST.left), (one) => one.watched);
    return show && { kind: "left", id: show.id, watched: show.watched, aired: show.aired, last: show.last };
  };
  const peopleSlides = ({ actors, directors }, title) => {
    const isFilm = (id) => title(id).type === "movie", [actor] = actors;
    const director = most(directors.map((one) => ({ ...one, films: one.titles.filter(isFilm) })), (one) => one.films.length);
    return [
      actor?.titles.length >= LEAST.actor && { kind: "actor", name: actor.name, seconds: actor.seconds, count: actor.titles.length, titles: actor.titles.slice(0, ACTOR_TITLES) },
      director?.films.length >= LEAST.director && { kind: "director", name: director.name, count: director.films.length, titles: director.films.slice(0, DIRECTOR_TITLES) },
    ];
  };

  const undated = (rows) => rows.map((row) => ({ ...row, years: null }));

  return {
    build(given, year) {
      const input = { ...given, legacy: undated(given.legacy), imports: undated(given.imports), covered: undated(given.covered) };
      const today = dayOf(input.now), { model, extra } = count({ ...input, year }), { topTitles, totals, people, genres } = model;
      const ready = extra.lines.length >= STORY_MIN_WATCHES && today >= `${year}-${STORY_FROM}` && today <= `${year + 1}-${STORY_TO}`;
      if (!ready) return { year, ready, titles: [], plays: [], slides: [] };
      const lines = [...extra.lines].sort(inTime), films = lines.filter((line) => line.type === "movie" && line.finished), [top] = topTitles;
      const slides = [
        { kind: "year", watches: lines.length },
        { kind: "hours", seconds: totals.seconds },
        weekSlide(films),
        clockSlide(lines),
        { kind: "top", id: top.id, count: top.count, seconds: top.seconds },
        extra.binge && { kind: "binge", ...extra.binge },
        genres.length > 0 && {
          kind: "genres",
          genres: genres.map(({ name, seconds }) => ({ name, seconds, titles: topTitles.filter((one) => extra.label(one.id).genres?.includes(name)).length })),
        },
        oldestSlide(films, extra.label, year),
        changedSlide(extra, year),
        leftSlide(model.dropped),
        ...peopleSlides(people, extra.title),
        { kind: "end", seconds: totals.seconds, films: totals.films, episodes: totals.episodes },
      ].filter(Boolean);
      // (the title with a changed opinion may not have been played that year)
      const ids = new Set([...topTitles.map((one) => one.id), ...slides.map((slide) => slide.id).filter(Boolean)]);
      const titles = [...ids].map((id) => {
        const { year: from, genres: own } = extra.label(id);
        return { ...extra.title(id), ...(from > 0 && { year: from }), ...(own?.length && { genres: own }) };
      });
      const plays = lines.map((line) => ({
        id: line.titleId, start: line.start, seconds: line.seconds,
        ...(line.finished && { finished: true }), ...(line.season != null && line.episode != null && { season: line.season, episode: line.episode }),
      }));
      return { year, ready, titles, plays, slides };
    },
  };
}
