// The rules of the Stats, History and story answers (vera/stats/contract.js, BRIDGE ANSWERS) that the approved sample diary
// doesn't show, each with a few lines of its own and an answer worked out by hand. Those of a build that isn't written yet
// are skipped (STUBS in answers-input.mjs).
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { veraDiaryContract as contract } from "../../stats/contract.js";
import { createStatsHistory } from "../../stats/history.js";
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
const undated = (title, seconds, more = {}) => ({
  ...line(title, "2026-01-01T00:00", seconds, more), day: "", start: 0, end: 0, source: "estimated",
});
// As api.js hands them over: once from the line, once from the title's own row
const opinions = (title, ...given) => given.flatMap(([opinion, at]) => {
  const one = { id: title.titleId, type: title.type, name: title.name, opinion, opinionAt: ms(at) };
  return [one, { ...one }];
});
const input = (more) => ({
  lines: [], imports: [], legacyDays: {}, legacy: [], opinions: [], aired: {}, series: () => null,
  now: ms("2026-12-21T12:00"), year: 2026, weekStart: 0, ...more,
});
const only = (list, ...keys) => list.map((x) => keys.map((key) => x[key]));
const rule = (part, name, check) => test(name, { skip: STUBS.includes(part) && `${part}.js is a stub` }, check);
const stats = (more) => createStatsSummary({}, {}).build(input(more));

describe("the stats' rules", () => {
  rule("summary", "old days are in the totals, and an old title or an import only adds what they don't have", () => {
    const [a, b, c] = [film("tt1", "A"), film("tt2", "B"), film("tt3", "C")];
    const diary = {
      lines: [line(a, "2026-12-10T20:00", 3600)],
      legacyDays: { "2024-05-01": 1000, "2026-12-10": 200 },
      imports: [undated(a, 500), undated(b, 4000)],
      legacy: [undated(a, 300, { finished: false }), undated(b, 1000, { finished: false }), undated(c, 700, { finished: false })],
    };
    const all = stats({ ...diary, year: "all" }), now = stats(diary), then = stats({ ...diary, year: 2024 });
    // A: 500 - 300, B: 4000 - 1000
    assert.deepEqual([all.totals.seconds, all.totals.estimatedSeconds, all.totals.films], [3600 + 1200 + 3200, 3200, 3]);
    assert.deepEqual(only(all.topTitles, "name", "seconds", "count", "estimated"), [["A", 4100, 2, true], ["B", 4000, 1, true], ["C", 700, 0, true]]);
    assert.deepEqual([now.totals.seconds, now.totals.films, "estimatedSeconds" in now.totals], [3800, 1, false]);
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
    assert.deepEqual(story({ lines: ten.slice(1) }), { year: 2026, ready: false, titles: [], slides: [] });
  });

  rule("story", "a slide with nothing to say is left out", () => {
    const { slides, titles } = story({ lines: ten });
    assert.deepEqual(slides, [
      { kind: "cover", titles: ["tt99"] },
      { kind: "total", seconds: 300, films: 0, episodes: 0, days: Object.fromEntries(ten.map((l) => [l.day, 30])) },
      { kind: "top", titles: [{ id: "tt99", count: 0, seconds: 300 }] },
      { kind: "closing", seconds: 300, titles: ["tt99"] },
    ]);
    assert.deepEqual(titles, [{ id: "tt99", type: "movie", name: "Plain" }]);
  });

  rule("story", "of equal decades it shows the newest", () => {
    const lines = [...ten, line(film("tt1", "A", { year: 1994 }), "2026-03-01T10:00", 50), line(film("tt2", "B", { year: 2003 }), "2026-03-01T12:00", 40)];
    assert.deepEqual(slide({ lines }, "decade"), { kind: "decade", decade: 2000, films: 1, titles: ["tt2"], decades: [{ decade: 1990, films: 1 }, { decade: 2000, films: 1 }] });
  });

  rule("story", "its binge has each episode once, and all the time", () => {
    const a = show("tt1", "A");
    const run = [["20:00", 1], ["20:10", 1], ["20:20", 2], ["20:30", 3]].map(([at, n]) => line(a, `2026-03-01T${at}`, 540, episode(n)));
    assert.deepEqual(slide({ lines: [...ten, ...run] }, "binge"), {
      kind: "binge", id: "tt1", day: "2026-03-01", start: run[0].start, end: run[3].end, seconds: 2160, episodes: [1, 2, 3].map((n) => episode(n)),
    });
  });

  rule("story", "its streak stays in the year, and is the first of equal ones", () => {
    const [a, b] = [film("tt1", "A"), film("tt2", "B")];
    const days = (list) => list.map(([day, title]) => line(title, `${day}T10:00`, 60));
    const over = days([["2025-12-31", a], ["2026-01-01", a], ["2026-01-02", a]]);
    assert.equal(slide({ lines: [...ten, ...over] }, "streak"), undefined);
    const two = days([["2026-03-01", b], ["2026-03-02", a], ["2026-03-03", b], ["2026-05-01", a], ["2026-05-02", a], ["2026-05-03", a]]);
    assert.deepEqual(slide({ lines: [...ten, ...over, ...two] }, "streak"), { kind: "streak", days: ["2026-03-01", "2026-03-02", "2026-03-03"].map((day) => ({ day, seconds: 60 })), titles: ["tt2", "tt1"] });
  });

  rule("story", "its liked genre is the one most of them have, as far as it is known", () => {
    const [a, b] = [film("tt1", "A", { genres: ["alpha", "Zeta"] }), film("tt2", "B", { genres: ["Zeta", "alpha"] })];
    const liked = [a, b, film("tt3", "C")].flatMap((t, i) => opinions(t, ["like", `2026-04-0${i + 1}T10:00`]));
    const slides = { lines: [...ten, line(a, "2026-03-01T10:00", 60)], imports: [undated(b, 60)], opinions: liked };
    assert.deepEqual(slide(slides, "liked"), { kind: "liked", count: 3, titles: ["tt3", "tt2", "tt1"], genre: { name: "Zeta", count: 2 } });
    assert.deepEqual(slide({ lines: ten, opinions: opinions(film("tt3", "C"), ["like", "2026-04-01T10:00"]) }, "liked"), { kind: "liked", count: 1, titles: ["tt3"] });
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
  });
});
