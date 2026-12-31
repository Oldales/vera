// The December story. Pure.
//
// createStatsStory(host, parts)
//   build(input, year) -> { year, ready, titles, slides } | null     as statsStory in contract.js; input as in summary.js
//     ready: at least STORY_MIN_WATCHES that year and today is between STORY_FROM and STORY_TO.
//     Its numbers are those of createStatsSummary's build for that year; only its longest streak is never more than the
//     days within the year.
import { veraDiaryContract } from "./contract.js";
import { veraStatsCount } from "./summary.js";

export function createStatsStory(_host, _parts) {
  const { dayOf, byTitle, newest, inTime, groupBy, count } = veraStatsCount;
  const { STORY_MIN_WATCHES, STORY_FROM, STORY_TO } = veraDiaryContract.NUMBERS;
  const COVER = 16, TOP = 5, DECADE = 8, STREAK_DAYS = 3;
  const ids = (list, most) => list.slice(0, most).map((one) => one.id);

  /** The last change of one title's opinion in the year, [was, became], or null (WatchDiarySpec, turns). */
  const changeOf = (own, year) => {
    const inYear = (one) => dayOf(one.opinionAt).startsWith(`${year}-`);
    if (newest(own.filter(inYear))?.opinion === "") return null;
    const turns = own.filter((one) => one.opinion).sort((a, b) => a.opinionAt - b.opinionAt).filter((one, i, list) => !i || list[i - 1].opinion !== one.opinion);
    return turns.map((one, i) => [turns[i - 1], one]).filter(([was, became]) => was && inYear(became)).at(-1) || null;
  };

  const changedSlide = (opinions, title, year) => {
    const [last] = [...opinions].map(([id, own]) => ({ title: title(id), change: changeOf(own, year) })).filter((one) => one.change)
      .sort((a, b) => b.change[1].opinionAt - a.change[1].opinionAt || byTitle(a.title, b.title));
    return last && { kind: "changed", id: last.title.id, opinions: last.change.map(({ opinion, opinionAt }) => ({ day: dayOf(opinionAt), opinion })) };
  };
  const streakSlide = ({ runs, days, lines }) => {
    const run = runs.reduce((best, one) => (one.length > best.length ? one : best), []);
    if (run.length < STREAK_DAYS) return null;
    const played = lines.filter((line) => run.includes(line.day)).sort(inTime).map((line) => line.titleId);
    return { kind: "streak", days: run.map((day) => ({ day, seconds: days.get(day) })), titles: [...new Set(played)] };
  };
  const likedSlide = (liked, label) => {
    if (!liked.length) return null;
    const [genre] = [...groupBy(liked.flatMap(({ id }) => [...new Set(label(id).genres || [])]), (name) => name)]
      .map(([name, own]) => ({ name, count: own.length })).sort((a, b) => b.count - a.count || (a.name < b.name ? -1 : 1));
    return { kind: "liked", count: liked.length, titles: ids(liked, COVER), ...(genre && { genre }) };
  };

  return {
    build(input, year) {
      const today = dayOf(input.now), { model, extra } = count({ ...input, year }), { topTitles, totals, liked, decades, people } = model;
      const ready = extra.lines.length >= STORY_MIN_WATCHES && today >= `${year}-${STORY_FROM}` && today <= `${year + 1}-${STORY_TO}`;
      if (!ready) return { year, ready, titles: [], slides: [] };
      const [actor, director] = [people.actors[0], people.directors[0]]
        .map((one) => one && { name: one.name, seconds: one.seconds, count: one.titles.length, titles: one.titles.slice(0, TOP) });
      const decade = decades.reduce((best, one) => (best?.films > one.films ? best : one), null), { binge, days } = extra;
      const slides = [
        { kind: "cover", titles: ids(topTitles, COVER) },
        { kind: "total", seconds: totals.seconds, films: totals.films, episodes: totals.episodes, days: Object.fromEntries(days) },
        { kind: "top", titles: topTitles.slice(0, TOP).map((top) => ({ id: top.id, count: top.count, seconds: top.seconds })) },
        (actor || director) && { kind: "people", ...(actor && { actor }), ...(director && { director }) },
        decade && { kind: "decade", ...decade, titles: ids(extra.byDecade.get(decade.decade), DECADE), decades },
        binge && { kind: "binge", ...binge },
        streakSlide(extra),
        likedSlide(liked, extra.label),
        changedSlide(extra.opinions, extra.title, year),
        {
          kind: "closing", seconds: totals.seconds, titles: ids(topTitles, TOP),
          ...(actor && { actor: actor.name }), ...(director && { director: director.name }), ...(binge && { binge: binge.episodes.length }),
        },
      ].filter(Boolean);
      const named = slides.flatMap((slide) => [slide.id, ...(slide.titles || []), ...[slide.actor, slide.director].flatMap((one) => one?.titles || [])]);
      return { year, ready, titles: [...new Set(named.map((one) => one?.id || one).filter(Boolean))].map(extra.title), slides };
    },
  };
}
