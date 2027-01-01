// The rules of the Stats, History and story answers (vera/stats/contract.js, BRIDGE ANSWERS) that the approved sample diary
// doesn't show, each with a few lines of its own and an answer worked out by hand. Those of a build that isn't written yet
// are skipped (STUBS in answers-input.mjs).
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { veraDiaryContract as contract } from "../../stats/contract.js";
import { createStatsHistory } from "../../stats/history.js";
import { veraSeriesMerge } from "../../stats/series-merge.js";
import { createStatsStory } from "../../stats/story.js";
import { createStatsSummary } from "../../stats/summary.js";
import { STUBS } from "./answers-input.mjs";

const MINUTE = 60000, DAY = 86400000;
const ms = (local) => new Date(local).getTime();
let made = 0;
const hex = () => (++made).toString(16).padStart(64, "0");
const film = (id, name, more = {}) => ({ titleId: id, type: "movie", name, ...more });
const show = (id, name, more = {}) => ({ titleId: id, type: "series", name, ...more });
const episode = (n) => ({ season: 1, episode: n });

// A line that starts at a local time and has so many seconds. `clock`: how long it took with its pauses
const line = (title, at, seconds, { finished = true, clock = seconds, ...more } = {}) => {
  const start = ms(at), end = start + clock * 1000;
  const made = {
    id: hex(), viewer: "main", ...title, ...more, ...(more.episode ? { videoId: `${title.titleId}:${more.season}:${more.episode}` } : {}),
    day: at.slice(0, 10), start, end, seconds, finished, editedAt: end, device: "phone", source: "vera", adult: "clean",
  };
  assert.deepEqual(contract.validateLine(made), { ok: true }, `${title.name} ${at}`);
  return made;
};
const undated = (title, seconds, { years, ...more } = {}) => ({
  ...line(title, "2026-01-01T00:00", seconds, more), day: "", start: 0, end: 0, source: "estimated", ...(years && { years }),
});
// As api.js hands them over: once from the line, once from the title's own row
const opinions = (title, ...given) => given.flatMap(([opinion, at]) => {
  const one = { id: title.titleId, type: title.type, name: title.name, opinion, opinionAt: ms(at), adult: "clean" };
  return [one, { ...one }];
});
const input = (more) => ({
  lines: [], imports: [], covered: [], legacyDays: {}, legacy: [], opinions: [], aired: {},
  now: ms("2026-12-21T12:00"), year: 2026, weekStart: 0, ...more,
});
const only = (list, ...keys) => list.map((x) => keys.map((key) => x[key]));
const rule = (part, name, check) => test(name, { skip: STUBS.includes(part) && `${part}.js is a stub` }, check);
const stats = (more) => createStatsSummary({}, {}).build(input(more));

describe("the stats' rules", () => {
  rule("summary", "old days are in the totals, and an old title or an import only adds what they don't have", () => {
    const [a, b, c] = [show("tt1", "A"), film("tt2", "B"), film("tt3", "C")];
    const diary = {
      lines: [line(a, "2026-12-10T20:00", 3600, episode(2))],
      legacyDays: { "2024-05-01": 1000, "2026-12-10": 200 },
      imports: [undated(a, 500, episode(1)), undated(b, 4000)],
      legacy: [undated(a, 300, { finished: false }), undated(b, 1000, { finished: false }), undated(c, 700, { finished: false })],
    };
    const all = stats({ ...diary, year: "all" }), now = stats(diary), then = stats({ ...diary, year: 2024 });
    // A: 500 - 300, B: 4000 - 1000
    assert.deepEqual([all.totals.seconds, all.totals.estimatedSeconds, all.totals.films, all.totals.episodes], [3600 + 1200 + 3200, 3200, 1, 2]);
    assert.deepEqual(only(all.topTitles, "name", "seconds", "count", "estimated"), [["A", 4100, 2, true], ["B", 4000, 1, true], ["C", 700, 0, true]]);
    assert.deepEqual([now.totals.seconds, now.totals.episodes, "estimatedSeconds" in now.totals], [3800, 1, false]);
    assert.deepEqual(only(now.topTitles, "name", "seconds", "estimated"), [["A", 3600, undefined]]);
    assert.deepEqual([then.totals.seconds, then.topTitles, then.chart.months[4]], [1000, [], 1000]);
    assert.deepEqual([all.years, all.since], [[2026, 2024], "2024-05-01"]);
    assert.equal(now.habits.weekdays.reduce((x, y) => x + y), 3600, "an old day has no hours");
  });

  rule("summary", "the chart ends today and has the same date a year earlier beside it", () => {
    const { chart } = stats({ lines: [line(film("tt1", "A"), "2026-12-10T20:00", 100)], legacyDays: { "2026-12-21": 7, "2025-12-10": 60, "2025-11-22": 5 } });
    const days = Object.fromEntries(chart.days.map((d) => [d.day, [d.seconds, d.before]]));
    assert.deepEqual([chart.days.length, days["2026-11-22"], days["2026-12-10"], days["2026-12-21"]], [30, [0, 5], [100, 60], [7, 0]]);
  });

  rule("summary", "equal ones go by name as plain text, then by id", () => {
    const { topTitles, genres } = stats({
      lines: [film("tt9", "Up", { genres: ["alpha", "Zeta"] }), film("tt5", "apple"), film("tt10", "Up"), film("tt7", "Zoo")].map((f) => line(f, "2026-12-10T20:00", 60)),
    });
    assert.deepEqual(only(topTitles, "name", "id"), [["Up", "tt10"], ["Up", "tt9"], ["Zoo", "tt7"], ["apple", "tt5"]]);
    assert.deepEqual(only(genres, "name"), [["Zeta"], ["alpha"]]);
  });

  rule("summary", "a streak counts days of a minute, old ones too, goes over New Year and can end yesterday", () => {
    const a = film("tt1", "A");
    const diary = {
      lines: [["2025-12-28", 59], ["2025-12-30", 60], ["2025-12-31", 60], ["2026-01-01", 60], ["2026-01-02", 60], ["2026-01-03", 59]].map(([day, seconds]) => line(a, `${day}T10:00`, seconds)),
      legacyDays: { "2025-12-29": 60 },
    };
    const totals = (now, year) => { const t = stats({ ...diary, now: ms(now), year }).totals; return [t.streak, t.longestStreak]; };
    assert.deepEqual(totals("2026-01-03T12:00", 2026), [5, 5]);
    assert.deepEqual(totals("2026-01-03T12:00", "all"), [5, 5]);
    assert.deepEqual(totals("2026-01-03T12:00", 2025), [undefined, 3]);
    assert.deepEqual(totals("2026-01-04T12:00", 2026), [0, 2], "yesterday had 59 s");
  });

  rule("summary", "hours count on from the start without the pauses, and a weekday is the line's day", () => {
    const a = film("tt1", "A");
    const { habits } = stats({ weekStart: 1, lines: [line(a, "2026-12-10T21:50", 1200, { clock: 3600 }), line(a, "2026-12-12T23:50", 1200)] });
    assert.deepEqual([21, 22, 23, 0].map((h) => habits.hours[h]), [600, 600, 600, 600]);
    assert.deepEqual(habits.weekdays, [0, 0, 0, 1200, 0, 1200, 0], "Thursday and Saturday, from Monday");
  });

  rule("summary", "a binge is three different episodes, each less than half an hour after the last ended", () => {
    const [a, b] = [show("tt1", "A"), show("tt2", "B")];
    const apart = [["20:00", 1], ["21:09", 2], ["22:19", 3]].map(([at, n]) => line(a, `2026-12-01T${at}`, 2400, episode(n)));
    assert.equal("binge" in stats({ lines: apart }).habits, false, "the third came exactly 30 minutes after");
    const twice = [["20:00", 1], ["20:20", 2], ["20:40", 1]].map(([at, n]) => line(a, `2026-12-01T${at}`, 1200, episode(n)));
    assert.equal("binge" in stats({ lines: twice }).habits, false, "one of the three was seen twice");
    const run = [
      line(a, "2026-12-05T20:00", 2400, episode(1)), line(a, "2026-12-05T21:09", 2400, { ...episode(2), finished: false }),
      line(a, "2026-12-05T21:50", 1200, episode(2)), line(a, "2026-12-05T22:20", 2400, episode(3)),
    ];
    const later = [1, 2, 3].map((n) => line(b, `2026-12-06T1${n}:00`, 3000, episode(n)));
    assert.deepEqual(stats({ lines: [...later, ...apart, ...run] }).habits.binge, { id: "tt1", day: "2026-12-05", episodes: 3, seconds: 8400 });
  });

  rule("summary", "again is a film finished before, whenever that was", () => {
    const [a, b, c] = [film("tt1", "A"), film("tt2", "B"), film("tt3", "C")];
    const lines = [
      line(a, "2024-03-01T20:00", 60), line(b, "2025-03-01T20:00", 60), line(b, "2025-04-01T20:00", 60), line(a, "2026-03-01T20:00", 60),
      line(c, "2026-03-02T20:00", 60), line(c, "2026-03-03T20:00", 60, { finished: false }),
    ];
    assert.deepEqual([2024, 2025, 2026, "all"].map((year) => stats({ lines, year }).habits.again), [[], ["tt2"], ["tt1"], ["tt2", "tt1"]]);
  });

  rule("summary", "a film is dropped a week after it was left, unless it was finished once", () => {
    const now = ms("2026-12-21T12:00"), left = { finished: false };
    const [a, b, c] = [film("tt1", "A"), film("tt2", "B"), film("tt3", "C")];
    const lines = [
      line(a, "2026-12-01T20:00", 900, left), line(a, "2026-12-13T20:00", 600, left),
      line(b, "2026-12-14T11:50", 600, left), // it ended exactly 7 days ago
      line(c, "2026-11-01T20:00", 6000), line(c, "2026-12-01T20:00", 600, left),
    ];
    const gone = [{ id: "tt1", type: "movie", name: "A", last: "2026-12-13", seconds: 600 }];
    assert.deepEqual(stats({ lines, now }).dropped, gone);
    assert.deepEqual(only(stats({ lines, now: now + 1 }).dropped, "id"), [["tt2"], ["tt1"]], "newest first");
  });

  rule("summary", "a show is dropped after 30 days with episodes left, each counted once, the imported ones too", () => {
    const [a, b, c] = [show("tt1", "A"), show("tt2", "B"), show("tt3", "C")], now = ms("2026-12-21T12:00");
    const at = (days) => { const d = new Date(now - days * DAY - 600000); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}T11:50`; };
    const lines = [
      ...[1, 2, 1, 2].map((n, i) => line(a, `2025-03-0${i + 1}T20:00`, 1800, episode(n))), line(a, "2025-03-05T20:00", 300, { ...episode(4), finished: false }),
      line(b, at(30), 600, episode(1)), // it ended exactly 30 days ago
      line(c, "2025-03-01T20:00", 600, episode(1)),
    ];
    const diary = { lines, now, imports: [undated(a, 1800, episode(3)), undated(a, 1800, episode(1))], aired: { tt1: 4, tt2: 2 } };
    const old = { id: "tt1", type: "series", name: "A", last: "2025-03-05", watched: 3, aired: 4 };
    assert.deepEqual(stats({ ...diary, year: 2025 }).dropped, [old]);
    assert.deepEqual(only(stats(diary).dropped, "id", "watched", "aired"), [["tt2", 1, 2]]);
    assert.deepEqual(stats({ ...diary, now: now - 1 }).dropped, []);
    assert.deepEqual(stats({ ...diary, year: 2025, aired: { tt1: 3 } }).dropped, [], "everything that came out was watched");
    assert.deepEqual(only(createStatsSummary({}, {}).dropped(input(diary)), "id"), [["tt2"], ["tt1"]], "every year together");
  });

  rule("summary", "an episode is the same one without its videoId, and a special isn't one of those that came out", () => {
    const a = show("tt1", "A"), bare = (n) => { const { videoId, ...rest } = line(a, `2026-03-0${n}T20:00`, 600, episode(1)); return rest; };
    const special = line(a, "2026-03-04T20:00", 600, { season: 0, episode: 1 });
    const watched = (...lines) => only(stats({ lines, aired: { tt1: 2 } }).dropped, "id", "watched", "aired");
    assert.deepEqual(watched(line(a, "2026-03-01T20:00", 600, episode(1)), bare(2)), [["tt1", 1, 2]]);
    assert.deepEqual(watched(bare(1), special), [["tt1", 1, 2]]);
    assert.deepEqual(watched(bare(1), line(a, "2026-03-02T20:00", 600, episode(2))), []);
    const run = [1, 2, 3].map((n) => { const { videoId, ...rest } = line(a, `2026-03-05T1${n}:00`, 3000, episode(n)); return rest; });
    assert.deepEqual(stats({ lines: run }).habits.binge, { id: "tt1", day: "2026-03-05", episodes: 3, seconds: 9000 });
  });

  rule("summary", "nothing is dropped that was watched to the end before Vera, also when a line covers that import", () => {
    const [a, b, c] = [film("tt1", "A"), show("tt2", "B"), show("tt3", "C")], left = { finished: false };
    const diary = {
      lines: [line(a, "2026-06-01T20:00", 600, left), line(b, "2026-06-02T20:00", 600, { ...episode(1), ...left }), line(c, "2026-06-03T20:00", 600, { ...episode(1), ...left })],
      imports: [undated(b, 1800, episode(2)), undated(c, 1800, episode(2))], aired: { tt2: 2, tt3: 3 },
    };
    const covered = [undated(a, 6000), undated(b, 1800, episode(1)), undated(c, 1800, episode(1))];
    assert.deepEqual(only(stats(diary).dropped, "id", "watched"), [["tt3", 1], ["tt2", 1], ["tt1", undefined]]);
    assert.deepEqual(only(stats({ ...diary, covered }).dropped, "id", "watched"), [["tt3", 2]]);
    const [without, all] = [{}, { covered }].map((more) => stats({ ...diary, ...more, year: "all" }));
    assert.deepEqual([all.totals, all.topTitles], [without.totals, without.topTitles], "they count nowhere else");
  });

  rule("summary", "a year has the old titles of that year, not only their hours", () => {
    const [a, b, c] = [show("tt1", "A"), film("tt2", "B", { year: 1994, genres: ["Crime"], cast: ["One"], directors: ["Two"] }), film("tt3", "C")];
    const old = (title, years) => undated(title, Object.values(years).reduce((x, y) => x + y), { finished: false, years });
    const diary = {
      lines: [line(a, "2026-12-30T20:00", 600, episode(2))], now: ms("2026-12-31T12:00"),
      legacyDays: { "2025-05-01": 1000, "2026-11-20": 5000 },
      imports: [undated(b, 9000)],
      legacy: [old(a, { 2026: 1000 }), old(b, { 2025: 1000, 2026: 4000 }), undated(c, 50, { finished: false })],
    };
    const now = stats(diary), then = stats({ ...diary, year: 2025 }), all = stats({ ...diary, year: "all" });
    assert.deepEqual(only(now.topTitles, "name", "seconds", "count", "estimated"), [["B", 4000, 0, true], ["A", 1600, 1, true]]);
    assert.deepEqual([now.totals.seconds, "estimatedSeconds" in now.totals], [5600, false], "the old days have their time already");
    assert.deepEqual([only(now.genres, "name", "seconds"), now.decades], [[["Crime", 4000]], [{ decade: 1990, films: 1 }]]);
    assert.deepEqual([only(now.people.actors, "name", "seconds"), only(now.people.directors, "name", "estimated")], [[["One", 4000]], [["Two", true]]]);
    assert.deepEqual(only(then.topTitles, "name", "seconds"), [["B", 1000]]);
    assert.deepEqual(only(all.topTitles, "name", "seconds"), [["B", 9000], ["A", 1600], ["C", 50]], "one whose years aren't known is in All time only");
  });

  rule("summary", "what was finished before Vera counts in its year, when that is known", () => {
    const [a, b, c, d] = [show("tt1", "A"), film("tt2", "B", { year: 1994, genres: ["Crime"], cast: ["One"] }), film("tt3", "C"), film("tt4", "D")];
    const before = (title, seconds, year, more) => undated(title, seconds, { ...more, years: { [year]: seconds } });
    const diary = {
      lines: [line(d, "2026-12-30T20:00", 600, { finished: false })], now: ms("2026-12-31T12:00"), legacyDays: { "2026-11-20": 1000 },
      imports: [before(a, 2400, 2026, episode(1)), before(a, 2400, 2026, episode(2)), before(b, 6000, 2026), undated(c, 5000), undated(a, 2400, episode(3))],
      legacy: [undated(b, 1000, { finished: false, years: { 2026: 1000 } })],
    };
    const now = stats(diary), then = stats({ ...diary, year: 2025 }), all = stats({ ...diary, year: "all" });
    assert.deepEqual([now.totals.films, now.totals.episodes, now.totals.seconds, now.totals.estimatedSeconds], [1, 2, 600 + 4800 + 6000, 4800 + 5000]);
    assert.deepEqual(only(now.topTitles, "name", "seconds", "count", "estimated"), [["B", 6000, 1, true], ["A", 4800, 2, true], ["D", 600, 0, undefined]]);
    assert.deepEqual([only(now.genres, "name"), only(now.people.actors, "name"), now.decades], [[["Crime"]], [["One"]], [{ decade: 1990, films: 1 }]]);
    assert.equal(now.chart.days.reduce((sum, one) => sum + one.seconds, 0), 600, "never in the chart");
    assert.deepEqual([then.totals.films, then.topTitles, now.years], [0, [], [2026]]);
    assert.deepEqual([all.totals.films, all.totals.episodes], [2, 3], "All time has those without a year too");
  });

  rule("summary", "a film finished before Vera stays in its year when it is played again in a later one", () => {
    const a = film("tt1", "A"), b = show("tt2", "B"), covered = [undated(a, 6000, { years: { 2026: 6000 } }), undated(b, 2400, { ...episode(1), years: { 2026: 2400 } })];
    const again = [line(a, "2027-02-01T20:00", 6000), line(b, "2027-02-02T20:00", 2400, episode(1))], at = { now: ms("2027-03-01T12:00"), covered };
    const count = (more) => { const { films, episodes } = stats({ ...at, ...more }).totals; return [films, episodes]; };
    assert.deepEqual([count({ lines: again, year: 2026 }), count({ lines: again, year: 2027 }), count({ lines: again, year: "all" })], [[1, 1], [1, 1], [1, 1]]);
    const same = [line(a, "2026-12-30T20:00", 6000), line(b, "2026-12-30T23:00", 2400, episode(2))];
    assert.deepEqual(count({ lines: same, year: 2026 }), [1, 2], "a line of that year counts instead, but only for its own episode");
  });

  rule("summary", "each label is from the newest row of the title that has it", () => {
    const rows = {
      lines: [
        line(film("tt1", "Old", { year: 1999, genres: ["Drama"], cast: ["One"] }), "2025-01-01T20:00", 60),
        line(film("tt1", "New", { genres: [], cast: ["Two"] }), "2026-01-01T20:00", 60),
      ],
      covered: [undated(film("tt1", "Import", { year: 1980, genres: ["Horror"], directors: ["Three"] }), 60)],
      legacy: [undated(film("tt1", "Total", { directors: ["Four"] }), 60, { finished: false }), undated(film("tt2", "Only", { genres: ["War"] }), 30, { finished: false })],
      opinions: opinions(film("tt1", "Said"), ["like", "2026-02-01T10:00"]),
    };
    for (const lines of [rows.lines, [...rows.lines].reverse()]) for (const year of [2025, 2026]) {
      const s = stats({ ...rows, lines, year });
      assert.deepEqual([s.topTitles[0].name, only(s.genres, "name"), s.decades], ["New", [["Drama"]], [{ decade: 1990, films: 1 }]]);
      assert.deepEqual([only(s.people.actors, "name", "estimated"), only(s.people.directors, "name")], [[["Two", undefined]], [["Three"]]]);
      assert.deepEqual(only(s.liked, "name"), year === 2026 ? [["New"]] : []);
    }
    const all = stats({ ...rows, year: "all" });
    assert.deepEqual([only(all.genres, "name"), only(all.people.directors, "name", "estimated")], [[["Drama"], ["War"]], [["Three", true]]]);
  });

  rule("summary", "liked is the last opinion given that year", () => {
    const [a, b, c] = [film("tt1", "A"), film("tt2", "B"), film("tt3", "C")];
    const diary = {
      opinions: [
        ...opinions(a, ["like", "2025-12-31T23:59"], ["dislike", "2026-01-01T00:01"]), ...opinions(b, ["dislike", "2026-02-01T10:00"], ["like", "2026-02-02T10:00"]),
        ...opinions(c, ["like", "2026-03-01T10:00"], ["", "2026-03-02T10:00"]), ...opinions(film("tt4", "D"), ["like", "2026-04-01T10:00"]),
      ],
    };
    assert.deepEqual([2025, 2026, "all"].map((year) => stats({ ...diary, year }).liked.map((t) => t.name)), [["A"], ["D", "B"], ["D", "B"]]);
  });

  rule("summary", "people go by titles, then time; a decade counts a film once, finished or not", () => {
    const [a, b, c] = [film("tt1", "A", { year: 1999, cast: ["Two"] }), film("tt2", "B", { year: 1990, cast: ["Two", "Tie"] }), film("tt3", "C", { year: 2001, cast: ["One"] })];
    const { people, decades } = stats({
      lines: [line(a, "2026-01-01T10:00", 100), line(a, "2026-01-02T10:00", 100), line(b, "2026-01-03T10:00", 300, { finished: false }), line(c, "2026-01-04T10:00", 9000), line(show("tt4", "S", { year: 2005 }), "2026-01-05T10:00", 60, episode(1))],
    });
    assert.deepEqual(people.actors, [{ name: "Two", seconds: 500, titles: ["tt2", "tt1"] }, { name: "One", seconds: 9000, titles: ["tt3"] }, { name: "Tie", seconds: 300, titles: ["tt2"] }]);
    assert.deepEqual(decades, [{ decade: 1990, films: 2 }, { decade: 2000, films: 1 }]);
  });
});

describe("History's rules", () => {
  const history = (more, options = {}) => createStatsHistory({}, {}).build(input(more), options);

  rule("history", "a day's rows go by their latest start, equal ones by id", () => {
    const [a, b, c] = [film("tt1", "A"), film("tt2", "B"), film("tt10", "C")];
    const lines = [line(a, "2026-12-10T10:00", 60), line(b, "2026-12-10T20:00", 60), line(c, "2026-12-10T20:00", 60), line(a, "2026-12-10T22:00", 60)];
    const { rows, days, next } = history({ lines });
    assert.deepEqual(only(rows, "id", "seconds"), [["tt1", 120], ["tt10", 60], ["tt2", 60]]);
    assert.deepEqual([days, next], [{ "2026-12-10": 240 }, ""]);
  });

  rule("history", "a row's opinion is the newest given there, and a clear is none", () => {
    const at = (opinion, time) => ({ opinion, opinionAt: ms(`2026-12-1${time}`) });
    const [a, b, c] = [film("tt1", "A"), film("tt2", "B"), film("kitsu:1", "C")];
    const lines = [
      line(a, "2026-12-10T10:00", 60, at("like", "2T10:00")), line(a, "2026-12-10T20:00", 60, at("dislike", "1T10:00")),
      line(b, "2026-12-10T10:00", 60, at("like", "1T10:00")), line(b, "2026-12-10T19:00", 60, at("", "2T10:00")), line(c, "2026-12-10T09:00", 60),
    ];
    const diary = { lines, opinions: [...opinions(a, ["like", "2026-12-12T10:00"], ["dislike", "2026-12-15T10:00"]), ...opinions(b, ["", "2026-12-12T10:00"])] };
    assert.deepEqual(only(history(diary).rows, "id", "opinion", "rating"), [["tt1", "like", "dislike"], ["tt2", undefined, ""], ["kitsu:1", undefined, null]]);
    assert.deepEqual(only(history({ ...diary, ratings: false }).rows, "opinion", "rating"), Array(3).fill([undefined, null]));
  });

  rule("history", "a row's name is the title's newest, on every day", () => {
    const lines = [line(film("tt1", "Old"), "2026-12-10T10:00", 60), line(film("tt1", "New"), "2026-12-11T10:00", 60)];
    assert.deepEqual(only(history({ lines }).rows, "day", "name"), [["2026-12-11", "New"], ["2026-12-10", "New"]]);
  });

  rule("history", "the next answer goes on where the last one stopped, also when a row came in above it", () => {
    const at = (day, minute) => `${day}T${String(8 + Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;
    const lines = Array.from({ length: 205 }, (_, i) => line(film(`tt${1000 + i}`, `F${i}`), i < 150 ? at("2026-12-10", i) : at("2026-12-09", i - 150), 60));
    const first = history({ lines });
    assert.deepEqual([first.rows.length, first.days], [contract.NUMBERS.HISTORY_ROWS, { "2026-12-10": 9000, "2026-12-09": 3300 }], "a day is whole, also when its rows aren't");
    assert.ok(first.next && typeof first.next === "string");
    const second = history({ lines: [line(film("tt1", "New"), "2026-12-11T10:00", 60), ...lines] }, { before: first.next });
    assert.deepEqual([second.rows.length, second.days, second.next], [5, { "2026-12-09": 3300 }, ""]);
    assert.equal(new Set([...first.rows, ...second.rows].map((row) => row.id)).size, 205);
  });
});

describe("the story's rules", () => {
  const story = (more, year = 2026) => createStatsStory({}, {}).build(input(more), year);
  const slide = (more, kind) => story(more).slides.find((s) => s.kind === kind);
  // Ten short lines that say nothing: two weeks apart, of a film with no year, people or genres
  const plain = film("tt99", "Plain");
  const ten = Array.from({ length: 10 }, (_, i) => line(plain, `2026-${String(i + 1).padStart(2, "0")}-15T10:00`, 30, { finished: false }));

  rule("story", "it is ready with ten lines, from December 1 to January 15", () => {
    const ready = (now, lines = ten) => story({ lines, now: ms(now) }).ready;
    assert.deepEqual(["2026-11-30T23:59", "2026-12-01T00:00", "2026-12-31T12:00", "2027-01-15T23:59", "2027-01-16T00:00"].map((now) => ready(now)), [false, true, true, true, false]);
    assert.deepEqual(story({ lines: ten.slice(1) }), { year: 2026, ready: false, titles: [], plays: [], slides: [] });
  });

  rule("story", "a slide with nothing to say is left out", () => {
    const { slides, titles, plays } = story({ lines: ten });
    assert.deepEqual(slides, [
      { kind: "year", watches: 10 },
      { kind: "hours", seconds: 300 },
      { kind: "clock", hour: 10, latest: { id: "tt99", end: ten[0].end } },
      { kind: "top", id: "tt99", count: 0, seconds: 300 },
      { kind: "end", seconds: 300, films: 0, episodes: 0 },
    ]);
    assert.deepEqual(titles, [{ id: "tt99", type: "movie", name: "Plain" }]);
    assert.deepEqual(plays, ten.map((l) => ({ id: "tt99", start: l.start, seconds: 30 })));
  });

  rule("story", "its hours have the old days too, and its plays only what was a line", () => {
    const before = undated(film("tt77", "Before the diary"), 9000, { finished: false, years: { 2026: 9000 } });
    const imports = [undated(film("tt78", "From the library"), 9000, { years: { 2026: 9000 } })];
    const { titles, slides, plays } = story({ lines: ten, legacy: [before], imports, covered: imports, legacyDays: { "2026-01-15": 5, "2026-02-01": 40, "2025-12-31": 9 } });
    assert.equal(titles.some((one) => one.id === "tt77" || one.id === "tt78"), false, "its slides are made of plays, and an old title has none");
    assert.deepEqual([slides[1].seconds, plays.reduce((all, one) => all + one.seconds, 0)], [345, 300]);
  });

  rule("story", "film night is the day with the most finished films, from five on, and only one odd film is named", () => {
    const nights = (...days) => slide({ lines: [...ten, ...days.map((day, i) => line(film(`tt${i + 1}`, `F${i}`), `2026-03-${day}T20:00`, 60))] }, "week");
    assert.equal(nights("07", "14", "21", "28"), undefined, "four films");
    assert.deepEqual(nights("07", "14", "21", "28", "06"), { kind: "week", weekday: 5, films: 4, of: 5, odd: { id: "tt5", weekday: 4 } });
    assert.deepEqual(nights("07", "14", "21", "05", "06"), { kind: "week", weekday: 5, films: 3, of: 5 });
    assert.deepEqual(nights("07", "14", "06", "13", "04"), { kind: "week", weekday: 4, films: 2, of: 5 }, "of equal days the first");
    assert.deepEqual(nights("07", "14", "21", "28", "28"), { kind: "week", weekday: 5, films: 5, of: 5 }, "no odd one");
  });

  rule("story", "a night goes on until five", () => {
    const latest = (...ends) => slide({ lines: [...ten, ...ends.map((at, i) => line(film(`tt${i + 1}`, `F${i}`), at, 3600))] }, "clock").latest.id;
    assert.equal(latest("2026-03-01T22:50", "2026-03-02T01:10", "2026-03-03T04:30"), "tt2", "half past five is a new day");
  });

  rule("story", "the oldest film is a finished one, of more than one, from two years ago or longer", () => {
    const oldest = (...films) => slide({ lines: [...ten, ...films.map(([year, more], i) => line(film(`tt${i + 1}`, `F${i}`, { year }), `2026-03-0${i + 1}T10:00`, 60, more))] }, "oldest");
    assert.deepEqual(oldest([2020], [1999], [1980, { finished: false }]), { kind: "oldest", id: "tt2", year: 1999 });
    assert.equal(oldest([1999]), undefined, "there is nothing it is older than");
    assert.equal(oldest([2025], [2026]), undefined);
  });

  rule("story", "a person needs titles: an actor two, a director three films", () => {
    const of = (n, more = {}) => Array.from({ length: n }, (_, i) => line(film(`tt${i + 1}`, `F${i}`, { cast: ["Ann"], directors: ["Bo"] }), `2026-03-0${i + 1}T10:00`, 600 - i, more));
    const [actor, director] = ["actor", "director"].map((kind) => (n) => slide({ lines: [...ten, ...of(n)] }, kind));
    assert.deepEqual([actor(1), director(2)], [undefined, undefined]);
    assert.deepEqual(actor(2), { kind: "actor", name: "Ann", seconds: 1199, count: 2, titles: ["tt1", "tt2"] });
    assert.deepEqual(actor(7).titles.length, 5);
    assert.deepEqual(director(3), { kind: "director", name: "Bo", count: 3, titles: ["tt1", "tt2", "tt3"] });
    const shows = [1, 2, 3].map((n) => line(show(`tt${n}`, `S${n}`, { directors: ["Bo"] }), `2026-03-0${n}T10:00`, 600, episode(1)));
    assert.equal(slide({ lines: [...ten, ...shows] }, "director"), undefined, "shows aren't films");
  });

  rule("story", "the show that waits is the one with the most watched, two or more", () => {
    const seen = (id, n, day) => Array.from({ length: n }, (_, i) => line(show(id, id), `2026-03-${day}T1${i}:00`, 600, episode(i + 1)));
    const left = (aired, ...lines) => slide({ lines: [...ten, ...lines.flat()], aired }, "left");
    assert.deepEqual(left({ tt1: 9, tt2: 9 }, seen("tt1", 3, "01"), seen("tt2", 2, "09")), { kind: "left", id: "tt1", watched: 3, aired: 9, last: "2026-03-01" });
    assert.equal(left({ tt1: 9 }, seen("tt1", 1, "01")), undefined);
    assert.equal(left({ tt1: 3 }, seen("tt1", 3, "01")), undefined, "seen to the end");
  });

  rule("summary", "one genre under two addons' names is one genre", () => {
    const [a, b, c] = [film("tt1", "A", { genres: ["Science Fiction", "Drama"] }), film("tt2", "B", { genres: ["Sci-Fi"] }), show("tt3", "C", { genres: ["Sci-Fi & Fantasy", "Sci-Fi", "Action & Adventure"] })];
    const lines = [line(a, "2026-03-01T10:00", 60), line(b, "2026-03-02T10:00", 70), line(c, "2026-03-03T10:00", 100, episode(1))];
    assert.deepEqual(only(stats({ lines }).genres, "name", "seconds"), [["Sci-Fi", 230], ["Action", 100], ["Adventure", 100], ["Fantasy", 100], ["Drama", 60]]);
  });
  rule("story", "its genres count how many titles each has", () => {
    const [a, b] = [film("tt1", "A", { genres: ["Drama", "War"] }), film("tt2", "B", { genres: ["Drama"] })];
    assert.deepEqual(slide({ lines: [...ten, line(a, "2026-03-01T10:00", 60), line(b, "2026-03-02T10:00", 70)] }, "genres"), {
      kind: "genres", genres: [{ name: "Drama", seconds: 130, titles: 2 }, { name: "War", seconds: 60, titles: 1 }],
    });
  });

  rule("story", "its binge has each episode once, and all the time", () => {
    const a = show("tt1", "A");
    const run = [["20:00", 1], ["20:10", 1], ["20:20", 2], ["20:30", 3]].map(([at, n]) => line(a, `2026-03-01T${at}`, 540, episode(n)));
    assert.deepEqual(slide({ lines: [...ten, ...run] }, "binge"), {
      kind: "binge", id: "tt1", day: "2026-03-01", start: run[0].start, end: run[3].end, seconds: 2160,
      episodes: [[1, 0], [2, 2], [3, 3]].map(([n, i]) => ({ ...episode(n), start: run[i].start })),
    });
  });

  rule("story", "a changed mind is one opinion and then the other, not one saved twice or cleared", () => {
    const changed = (...given) => slide({ lines: ten, opinions: opinions(film("tt1", "A"), ...given) }, "changed")?.opinions.map((o) => `${o.opinion} ${o.day}`);
    assert.equal(changed(["like", "2026-03-01T10:00"]), undefined, "both copies of one");
    assert.equal(changed(["like", "2026-03-01T10:00"], ["", "2026-04-01T10:00"], ["like", "2026-05-01T10:00"]), undefined);
    assert.deepEqual(changed(["dislike", "2025-03-01T10:00"], ["like", "2026-05-01T10:00"], ["like", "2026-06-01T10:00"]), ["dislike 2025-03-01", "like 2026-05-01"]);
    assert.deepEqual(changed(["dislike", "2026-03-01T10:00"], ["", "2026-04-01T10:00"], ["like", "2026-05-01T10:00"]), ["dislike 2026-03-01", "like 2026-05-01"]);
    assert.equal(changed(["dislike", "2026-03-01T10:00"], ["like", "2026-05-01T10:00"], ["", "2026-06-01T10:00"]), undefined, "it is cleared now");
    assert.equal(changed(["dislike", "2025-03-01T10:00"], ["like", "2025-05-01T10:00"]), undefined, "not this year");
    const two = [...opinions(film("tt1", "A"), ["like", "2026-01-01T10:00"], ["dislike", "2026-06-01T10:00"]), ...opinions(film("tt2", "B"), ["like", "2026-02-01T10:00"], ["dislike", "2026-05-01T10:00"])];
    assert.equal(slide({ lines: ten, opinions: two }, "changed").id, "tt1", "the latest change");
    assert.deepEqual(only(story({ lines: ten, opinions: two }).titles, "id"), [["tt99"], ["tt1"]], "its title is there, though it wasn't played");
  });
});

// tt7 is season 7 of tt1. Its third episode is one that tt1 doesn't have
describe("a split series", () => {
  const split = show("tt7", "Lost Galaxy"), whole = show("tt1", "Power Rangers");
  const verdict = { splitId: "tt7", parentId: "tt1", parentName: "Power Rangers", season: 7, videoId: "tt1:7:1", map: { "tt7:1:1": "tt1:7:1", "tt7:1:2": "tt1:7:2" } };
  const known = (id) => (id === "tt7" ? verdict : id === "tt1" ? null : undefined);
  const shown = (rows, refused = () => false) => veraSeriesMerge.shown(rows, known, refused);
  const seventh = (n) => ({ season: 7, episode: n });
  const lines = [
    line(split, "2026-03-01T20:00", 1200, episode(1)), line(whole, "2026-03-01T20:25", 1200, seventh(1)),
    line(split, "2026-03-01T20:50", 1200, episode(2)), line(split, "2026-03-01T21:15", 1200, episode(3)),
    line(whole, "2026-03-01T21:40", 1200, episode(3)), // another one than tt7's third
  ];

  test("its rows are the merged show's, with its episodes, and stay in the diary as they were", () => {
    const before = structuredClone(lines), merged = shown(lines);
    assert.deepEqual(only(merged, "titleId", "name", "videoId", "season", "episode"), [
      ["tt1", "Power Rangers", "tt1:7:1", 7, 1], ["tt1", "Power Rangers", "tt1:7:1", 7, 1], ["tt1", "Power Rangers", "tt1:7:2", 7, 2], ["tt1", "Power Rangers", "tt7:1:3", undefined, undefined],
      ["tt1", "Power Rangers", "tt1:1:3", 1, 3],
    ]);
    assert.deepEqual([only(merged, "id", "start"), lines], [only(lines, "id", "start"), before]);
    const bare = lines.map(({ videoId, ...rest }) => rest); // as wireLine can leave them
    assert.deepEqual(shown(bare).map(contract.videoOf), merged.map((l) => l.videoId), "the same ones without a videoId");
    const other = [line(film("tt5", "Film"), "2026-03-02T20:00", 60), ...opinions(film("tt6", "Other"), ["like", "2026-03-02T21:00"])];
    assert.deepEqual(shown(other), other, "not a split, or not looked at yet");
    assert.deepEqual(shown(opinions(split, ["like", "2026-03-02T10:00"])), opinions(whole, ["like", "2026-03-02T10:00"]));
    assert.deepEqual(only(shown([undated(split, 90)]), "titleId", "name", "videoId"), [["tt1", "Power Rangers", undefined]], "an old title has no video");
  });

  test("it is out when its own id is refused, or the merged show's", () => {
    const refuse = (...ids) => shown([...lines, ...opinions(split, ["like", "2026-03-02T10:00"])], (id) => ids.includes(id)).length;
    assert.deepEqual([refuse(), refuse("tt1"), refuse("tt7"), refuse("tt5")], [7, 0, 2, 7]);
    assert.deepEqual(only(shown(lines, (_id, _type, row) => row.episode === 2), "episode"), [[1], [1], [undefined], [3]], "one row by itself");
  });

  test("showing it again takes out every id it was hidden under", () => {
    const hidden = ["tt7", "tt1", "tt5"], hiding = (ids) => shown(lines, (id) => ids.includes(id)).length;
    const again = (id) => { const gone = veraSeriesMerge.idsOf(hidden, id, known); return hidden.filter((x) => !gone.includes(x)); };
    assert.deepEqual([veraSeriesMerge.idsOf(hidden, "tt1", known), veraSeriesMerge.idsOf(hidden, "tt7", known)], [["tt7", "tt1"], ["tt7", "tt1"]]);
    assert.deepEqual([again("tt1"), again("tt5")], [["tt5"], ["tt7", "tt1"]]);
    assert.deepEqual([hiding(hidden), hiding(["tt7"]), hiding(again("tt1"))], [0, 2, 5]);
  });

  test("an opinion is judged by its own class, as the other rows are", () => {
    const [clean, adult] = [film("tt5", "Film"), film("tt6", "Other")].map((t) => opinions(t, ["like", "2026-03-02T10:00"]));
    const rows = [...clean, ...adult.map((o) => ({ ...o, adult: "adult" })), ...opinions(split, ["like", "2026-03-02T10:00"]).map((o) => ({ ...o, adult: "legacy" }))];
    const notClean = (_id, _type, row) => row.adult !== "clean";
    assert.deepEqual(shown(rows, notClean), clean);
    assert.deepEqual(shown([{ ...clean[0], adult: undefined }], notClean), [], "a missing class isn't clean");
    assert.deepEqual(only(shown(rows), "id", "adult"), [["tt5", "clean"], ["tt5", "clean"], ["tt6", "adult"], ["tt6", "adult"], ["tt1", "legacy"], ["tt1", "legacy"]]);
  });

  rule("summary", "it is one show in every list, and an episode seen under both ids is one", () => {
    const [imports, covered] = [[undated(whole, 900, seventh(4))], [undated(split, 900, episode(2))]].map((rows) => shown(rows));
    const given = shown([...opinions(split, ["dislike", "2026-03-02T10:00"]), ...opinions(whole, ["like", "2026-03-03T10:00"])]);
    const s = stats({ lines: shown(lines), imports, covered, opinions: given, aired: { tt1: 9 }, year: "all" });
    assert.deepEqual(only(s.topTitles, "id", "name", "count", "seconds"), [["tt1", "Power Rangers", 6, 6900]]);
    assert.deepEqual(s.habits.binge, { id: "tt1", day: "2026-03-01", episodes: 4, seconds: 6000 });
    assert.deepEqual(only(s.dropped, "id", "watched", "aired"), [["tt1", 5, 9]]);
    assert.deepEqual(only(s.liked, "id", "name"), [["tt1", "Power Rangers"]]);
  });

  rule("story", "its binge has the split's own episode, without a number, and the merged show's", () => {
    const { slides } = createStatsStory({}, {}).build(input({ lines: shown([...lines, ...lines.map((l) => ({ ...l, id: hex() }))]) }), 2026);
    assert.deepEqual(slides.find((s) => s.kind === "binge").episodes.map(({ season, episode }) => ({ season, episode })), [seventh(1), seventh(2), { season: null, episode: null }, episode(3)]);
  });

  rule("history", "it is one row a day, with the merged show's seasons and episodes", () => {
    const { rows } = createStatsHistory({}, {}).build(input({ lines: shown(lines) }), {});
    assert.deepEqual(only(rows, "id", "name", "seconds"), [["tt1", "Power Rangers", 6000]]);
    assert.deepEqual(only(rows[0].lines, "id", "season", "episode"), lines.map((l, i) => [l.id, ...[[7, 1], [7, 1], [7, 2], [null, null], [1, 3]][i]]));
  });
});
