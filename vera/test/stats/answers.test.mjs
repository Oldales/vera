// The answers the Stats and History pages read (vera/stats/contract.js, BRIDGE ANSWERS), frozen with the approved mockup:
// what they look like, that the viewer's rules reach every title in them, and what the sample diary answers.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { VERA_LISTS } from "../../bridge/engine-rpc.js";
import { veraDiaryContract as contract } from "../../stats/contract.js";
import { createStatsHistory } from "../../stats/history.js";
import { createStatsStory } from "../../stats/story.js";
import { createStatsSummary } from "../../stats/summary.js";
import { API_ADDS, statsHistory, statsInput, statsStory, statsV3, STUBS } from "./answers-input.mjs";

const YEARS = [2026, 2025, "all"];
const sum = (list, of = (x) => x) => list.reduce((total, x) => total + of(x), 0);
const time = (seconds) => { const m = Math.round(seconds / 60); return m < 60 ? `${m}m` : `${Math.floor(m / 60)}h${String(m % 60).padStart(2, "0")}m`; };
const without = (answer, keys) => Object.fromEntries(Object.entries(answer).filter(([key]) => !keys.includes(key)));
const keys = (value, required, optional = [], what = "") => {
  const has = Object.keys(value);
  assert.deepEqual(required.filter((key) => !has.includes(key)), [], `${what} is missing`);
  assert.deepEqual(has.filter((key) => !required.includes(key) && !optional.includes(key)), [], `${what} has more`);
};
const isTitle = (value) => !!value && typeof value === "object" && "id" in value && "type" in value;
// Where in an answer a title is, by the name of its top list
const titlePlaces = (value, top = "", found = new Set()) => {
  if (isTitle(value)) found.add(top);
  if (value && typeof value === "object") for (const [key, v] of Object.entries(value)) titlePlaces(v, top || key, found);
  return [...found].sort();
};
const TITLE = ["id", "type", "name"];

describe("the shape of the stats", () => {
  for (const year of YEARS) {
    test(`${year}`, () => {
      const a = statsV3[year];
      keys(a, ["v", "year", "years", "since", "totals", "chart", "topTitles", "liked", "people", "genres", "decades", "habits", "dropped"], ["off", "loading", "full", "story"], "statsV3");
      assert.deepEqual([a.v, a.year, a.story], [3, year, year === 2026 ? 2026 : undefined]);
      keys(a.totals, ["seconds", "films", "episodes", "longestStreak"], ["estimatedSeconds", "streak"], "totals");
      assert.equal("streak" in a.totals, year !== 2025, "a finished year has no streak");
      assert.equal("estimatedSeconds" in a.totals, year === "all");
      assert.ok(a.totals.longestStreak >= (a.totals.streak || 0));

      if (year === 2025) {
        keys(a.chart, ["months"]);
        assert.equal(a.chart.months.length, 12);
        assert.equal(sum(a.chart.months), a.totals.seconds);
      } else {
        keys(a.chart, ["days"]);
        assert.equal(a.chart.days.length, 30);
        a.chart.days.forEach((day) => keys(day, ["day", "seconds", "before"], [], "a day"));
        assert.deepEqual([a.chart.days[0].day, a.chart.days.at(-1).day], ["2026-11-22", "2026-12-21"]);
      }

      a.topTitles.forEach((t) => keys(t, [...TITLE, "count", "seconds"], ["estimated"], "a top title"));
      assert.equal(sum(a.topTitles, (t) => t.seconds), a.totals.seconds);
      assert.equal(sum(a.topTitles.filter((t) => t.type === "movie"), (t) => t.count), a.totals.films);
      assert.equal(sum(a.topTitles.filter((t) => t.type !== "movie"), (t) => t.count), a.totals.episodes);
      assert.ok(a.topTitles.every((t, i) => !i || a.topTitles[i - 1].seconds >= t.seconds), "most seconds first");
      a.liked.forEach((t) => keys(t, TITLE, [], "a liked title"));
      a.dropped.forEach((t) => keys(t, [...TITLE, "last", ...(t.type === "movie" ? ["seconds"] : ["watched", "aired"])], [], "a dropped title"));

      const known = new Set(a.topTitles.map((t) => t.id));
      keys(a.people, ["actors", "directors"]);
      for (const person of [...a.people.actors, ...a.people.directors]) {
        keys(person, ["name", "seconds", "titles"], ["estimated"], person.name);
        assert.ok(person.titles.length && person.titles.every((id) => known.has(id)), person.name);
        assert.equal(sum(a.topTitles.filter((t) => person.titles.includes(t.id)), (t) => t.seconds), person.seconds, person.name);
      }
      assert.ok(a.people.actors.length <= 3 && a.people.directors.length <= 3 && a.genres.length <= 5);
      a.genres.forEach((g) => keys(g, ["name", "seconds"], ["browse"], "a genre"));
      a.decades.forEach((d) => keys(d, ["decade", "films"], [], "a decade"));
      assert.equal(sum(a.decades, (d) => d.films), a.topTitles.filter((t) => t.type === "movie").length);
      keys(a.habits, ["hours", "weekdays", "again"], ["binge"], "habits");
      assert.deepEqual([a.habits.hours.length, a.habits.weekdays.length], [24, 7]);
      for (const list of [a.habits.hours, a.habits.weekdays]) assert.equal(sum(list), a.totals.seconds - (a.totals.estimatedSeconds || 0), "estimates have no hour");
      if (a.habits.binge) keys(a.habits.binge, ["id", "day", "episodes", "seconds"], [], "the binge");
      for (const id of [...a.habits.again, ...(a.habits.binge ? [a.habits.binge.id] : [])]) assert.ok(known.has(id), id);
    });
  }

  test("History", () => {
    const a = statsHistory;
    keys(a, ["rows", "days", "next", "watches", "since", "imported", "hidden"], ["off", "loading", "full"], "statsHistory");
    assert.ok(a.rows.length <= contract.NUMBERS.HISTORY_ROWS);
    for (const row of a.rows) {
      keys(row, [...TITLE, "day", "seconds", "rating", "lines"], ["opinion"], "a row");
      row.lines.forEach((l) => keys(l, ["id", "season", "episode", "start", "end", "seconds", "finished"], [], "a row's line"));
      assert.equal(sum(row.lines, (l) => l.seconds), row.seconds);
      assert.ok(row.lines.every((l, i) => !i || row.lines[i - 1].start < l.start), "oldest first");
      assert.ok(["like", "dislike", "", null].includes(row.rating));
    }
    assert.equal(new Set(a.rows.map((row) => `${row.day} ${row.id}`)).size, a.rows.length, "one row per title and day");
    assert.ok(a.rows.every((row, i) => !i || a.rows[i - 1].day > row.day || (a.rows[i - 1].day === row.day && a.rows[i - 1].lines.at(-1).start > row.lines.at(-1).start)), "newest first");
    for (const [day, seconds] of Object.entries(a.days)) assert.equal(sum(a.rows.filter((row) => row.day === day), (row) => row.seconds), seconds, day);
    assert.equal(sum(a.rows, (row) => row.lines.length), a.watches);
    a.imported.forEach((t) => keys(t, [...TITLE, "count", "seconds"], [], "an imported title"));
  });

  test("the December story", () => {
    keys(statsStory, ["year", "ready", "titles", "plays", "slides"], [], "statsStory");
    const FIELDS = {
      year: ["watches"], hours: ["seconds"], week: ["weekday", "films", "of", "odd"], clock: ["hour", "latest"], top: ["id", "count", "seconds"],
      binge: ["id", "day", "start", "end", "seconds", "episodes"], genres: ["genres"], oldest: ["id", "year"], changed: ["id", "opinions"],
      left: ["id", "watched", "aired", "last"], actor: ["name", "seconds", "count", "titles"], director: ["name", "count", "titles"], end: ["seconds", "films", "episodes"],
    };
    assert.deepEqual(statsStory.slides.map((slide) => slide.kind), Object.keys(FIELDS));
    const known = new Set(statsStory.titles.map((t) => t.id));
    for (const slide of statsStory.slides) {
      keys(slide, ["kind", ...FIELDS[slide.kind]], [], slide.kind);
      for (const id of [slide.id, slide.odd?.id, slide.latest?.id, ...(slide.titles || [])].filter(Boolean)) assert.ok(known.has(id), `${slide.kind} ${id}`);
    }
    for (const play of statsStory.plays) {
      keys(play, ["id", "start", "seconds"], ["finished", "season", "episode"], "a play");
      assert.ok(known.has(play.id));
    }
  });
});

describe("the viewer's rules reach every title", () => {
  const ANSWERS = [
    ...YEARS.map((year) => ["phone.statsV3", statsV3[year], ["dropped", "liked", "topTitles"]]),
    ["phone.statsHistory", { ...statsHistory, hidden: [{ id: "tt1517268", type: "movie", name: "Barbie" }] }, ["hidden", "imported", "rows"]],
    ["phone.statsStory", statsStory, ["titles"]],
    ["phone.statsDecadeTitles", { items: [{ id: "tt1", type: "movie", name: "A", year: 2011 }], seen: [{ id: "tt2", type: "movie", name: "B" }] }, ["items", "seen"]],
  ];

  test("titles are only in the lists the phone judges, and one that isn't allowed leaves all of them", async () => {
    for (const [method, answer, lists] of ANSWERS) {
      assert.deepEqual(titlePlaces(answer).filter((place) => !lists.includes(place)), [], method);
      for (const list of lists) {
        if (!answer[list].length) continue;
        const gone = answer[list][0].id;
        const kept = await VERA_LISTS[method](answer, async (titles) => titles.filter((t) => isTitle(t) && t.id !== gone));
        for (const other of lists) assert.deepEqual(kept[other], answer[other].filter((t) => t.id !== gone), `${method} ${other}`);
        assert.deepEqual(without(kept, lists), without(answer, lists), `${method}: the rest stays`);
      }
      const all = await VERA_LISTS[method](answer, async (titles) => titles);
      assert.deepEqual(all, answer);
    }
  });

  test("no answer stays no answer", async () => {
    for (const method of ["phone.statsV3", "phone.statsHistory", "phone.statsStory", "phone.statsDecadeTitles"]) {
      assert.equal(await VERA_LISTS[method](null, () => assert.fail("nothing to judge")), null);
      assert.deepEqual(await VERA_LISTS[method]({ off: true }, () => assert.fail("nothing to judge")), { off: true });
    }
  });
});

// Typed in from the mockup the owner approved, so the fixture can't drift away from it
describe("the approved numbers", () => {
  const name = (id) => statsV3.all.topTitles.find((t) => t.id === id).name;
  const top = (year) => statsV3[year].topTitles.slice(0, 5).map((t) => `${t.name} ${t.count} ${time(t.seconds)}`);
  const people = (list) => list.map((p) => `${p.name} ${p.titles.length} ${time(p.seconds)}`);

  test("2026", () => {
    const a = statsV3[2026], days = a.chart.days;
    assert.deepEqual([Math.round(a.totals.seconds / 3600), a.totals.films, a.totals.episodes, a.totals.streak, a.totals.longestStreak], [129, 22, 106, 5, 8]);
    assert.deepEqual([time(sum(days, (d) => d.seconds)), time(sum(days, (d) => d.seconds - d.before))], ["26h14m", "9h12m"]);
    assert.deepEqual(top(2026), ["Andor 24 18h14m", "Severance 19 14h44m", "The Bear 21 11h38m", "Shogun 10 9h21m", "Slow Horses 12 8h44m"]);
    assert.deepEqual([a.topTitles.length, a.liked.length], [29, 17]);
    assert.deepEqual(people(a.people.actors), ["Rebecca Ferguson 3 10h15m", "Timothée Chalamet 3 9h42m", "Zendaya 2 7h49m"]);
    assert.deepEqual(people(a.people.directors), ["Denis Villeneuve 6 16h42m", "Christopher Nolan 3 9h12m", "David Fincher 3 6h56m"]);
    assert.deepEqual(a.genres.map((g) => `${g.name} ${Math.round(g.seconds / 3600)}`), ["Drama 113", "Adventure 55", "Mystery 35", "Action 34", "Sci-Fi 23"]);
    assert.deepEqual(a.decades, [{ decade: 1990, films: 2 }, { decade: 2000, films: 2 }, { decade: 2010, films: 11 }, { decade: 2020, films: 6 }]);
    const busiest = (list) => list.indexOf(Math.max(...list));
    assert.deepEqual([busiest(a.habits.hours), busiest(a.habits.weekdays)], [21, 5], "Saturdays around 21:00");
    const { binge } = a.habits;
    assert.deepEqual([name(binge.id), binge.day, binge.episodes, time(binge.seconds)], ["Severance", "2026-01-17", 7, "5h26m"]);
    assert.deepEqual(a.habits.again.map(name), ["Dune", "Blade Runner 2049", "Dune: Part Two", "Interstellar"]);
    assert.deepEqual(a.dropped.map((t) => [t.name, t.last, t.seconds ?? `${t.watched} of ${t.aired}`]).slice(0, 2), [["Dark", "2026-10-04", "10 of 26"], ["Tenet", "2026-05-30", 3240]]);
    assert.deepEqual([a.dropped.length, a.dropped[2].name, a.dropped[2].watched, a.dropped[2].aired], [3, "Silo", 3, 20]);
  });

  test("2025 and all time", () => {
    const [a, all] = [statsV3[2025], statsV3.all];
    assert.deepEqual([time(a.totals.seconds), a.totals.films, a.totals.episodes, a.totals.longestStreak, a.topTitles.length, a.liked.length], ["30h28m", 6, 23, 2, 9, 2]);
    assert.deepEqual([name(a.habits.binge.id), a.habits.binge.episodes, time(a.habits.binge.seconds)], ["Dark", 3, "2h40m"]);
    assert.deepEqual([time(all.totals.seconds), time(all.totals.estimatedSeconds), all.totals.films, all.totals.episodes, all.topTitles.length, all.liked.length], ["289h15m", "129h47m", 30, 269, 38, 19]);
    assert.deepEqual(all.decades.map((d) => d.films), [2, 3, 13, 9]);
    assert.deepEqual(all.topTitles.filter((t) => t.estimated).map((t) => t.name).sort(), statsHistory.imported.map((t) => t.name).sort());
    assert.deepEqual([statsHistory.watches, statsHistory.since, statsHistory.imported.length], [159, "2025-10-18", 5]);
  });

  test("the story says what the year's page says", () => {
    const slide = Object.fromEntries(statsStory.slides.map((s) => [s.kind, s])), a = statsV3[2026], of = ({ kind, ...rest }) => rest;
    assert.deepEqual([slide.year.watches, statsStory.plays.length, sum(statsStory.plays.map((p) => p.seconds))], [130, 130, a.totals.seconds]);
    assert.deepEqual([slide.hours.seconds, of(slide.end)], [a.totals.seconds, { seconds: a.totals.seconds, films: 22, episodes: 106 }]);
    assert.deepEqual([slide.week.weekday, slide.week.films, slide.week.of, name(slide.week.odd.id), slide.week.odd.weekday], [5, 21, 22, "Wonka", 4]);
    assert.deepEqual([slide.clock.hour, name(slide.clock.latest.id), new Date(slide.clock.latest.end).toTimeString().slice(0, 5)], [21, "Heat", "00:43"]);
    assert.deepEqual([name(slide.top.id), slide.top.count, time(slide.top.seconds)], ["Andor", 24, "18h14m"]);
    assert.deepEqual([slide.binge.id, slide.binge.episodes.length, slide.binge.seconds], [a.habits.binge.id, a.habits.binge.episodes, a.habits.binge.seconds]);
    assert.deepEqual(slide.genres.genres.map(({ name, seconds }) => ({ name, seconds })), a.genres.map(({ name, seconds }) => ({ name, seconds })));
    assert.deepEqual(slide.genres.genres.map((g) => `${g.name} ${Math.round(g.seconds / 3600)}h ${g.titles}`), ["Drama 113h 25", "Adventure 55h 9", "Mystery 35h 9", "Action 34h 8", "Sci-Fi 23h 4"]);
    assert.deepEqual([name(slide.oldest.id), slide.oldest.year], ["Seven", 1995]);
    assert.deepEqual([name(slide.changed.id), slide.changed.opinions], ["Blade Runner 2049", [{ day: "2025-11-08", opinion: "dislike" }, { day: "2026-08-15", opinion: "like" }]]);
    assert.deepEqual([name(slide.left.id), slide.left.watched, slide.left.aired, slide.left.last], ["Dark", 10, 26, "2026-10-04"]);
    assert.deepEqual([slide.actor.name, slide.actor.count, time(slide.actor.seconds), slide.actor.titles.map(name)], ["Rebecca Ferguson", 3, "10h15m", ["Dune: Part Two", "Dune", "Silo"]]);
    assert.deepEqual([slide.director.name, slide.director.count, slide.director.titles.length], ["Denis Villeneuve", 6, 6]);
  });
});

describe("the sample diary", () => {
  test("is made of lines a device can have", () => {
    const { lines, imports } = statsInput();
    for (const line of [...lines, ...imports]) assert.deepEqual(contract.validateLine(line), { ok: true }, `${line.name} ${line.day}`);
    assert.equal(new Set([...lines, ...imports].map((line) => line.id)).size, 159 + 142);
  });

  // The same diary through the real builds. It has no old days, no ties, one page of History and nobody waiting to be
  // dropped, so a build that passes here can still be wrong: answers-rules.test.mjs has those
  const BUILDS = {
    summary: () => {
      const summary = createStatsSummary({}, {});
      return YEARS.map((year) => [summary.build(statsInput(year)), without(statsV3[year], API_ADDS.statsV3)]);
    },
    history: () => [[createStatsHistory({}, {}).build(statsInput(), {}), without(statsHistory, API_ADDS.statsHistory)]],
    story: () => [[createStatsStory({}, {}).build(statsInput(), 2026), statsStory]],
  };
  for (const [part, build] of Object.entries(BUILDS)) {
    test(`${part} answers what was approved`, () => {
      for (const [got, want] of build()) assert.deepEqual(got, STUBS.includes(part) ? null : want);
    });
  }
});
