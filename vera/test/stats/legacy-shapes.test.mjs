// The answers the apps read today, pinned while the diary is built next to them (stats plan, item 21): phone.stats()
// with no version (iPhone) and with v2 (Android), stats.summary() (TV), stats.all() (recommendations), and the page
// and picture Windows and the TV's old panel show (statsPanel, saveYear).
//
// vera/test/fixtures/stats-legacy-shapes.json was recorded from the code before the diary (commit 7ea1522) and is
// compared as text, so a changed key order or a number turned into a string fails too. Nothing in Waves 0 to 2 may
// change it, except H2 for the panel and saveYear, in its own PR.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import vm from "node:vm";
import { describe, test } from "node:test";
import { repoRoot } from "../repo.mjs";

const read = (rel) => readFileSync(join(repoRoot, rel), "utf8").replace(/\r\n/g, "\n");
const skip = !repoRoot;

// Sunday December 20 2026, 20:00 where the viewer lives, whatever the machine's own time zone and language are
const NOW = [2026, 11, 20, 20, 0, 0];
function clock() {
  const RealDate = Date;
  const fixed = new RealDate(...NOW).getTime();
  return class FakeDate extends RealDate {
    constructor(...args) { if (args.length === 0) super(fixed); else super(...args); }
    static now() { return fixed; }
    toLocaleDateString(_, options) { return super.toLocaleDateString("en-US", options); }
  };
}
const dayKey = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

// This device's recorded stats, and the copy the profile's other device shared
const MINE = {
  v: 1,
  since: Date.UTC(2026, 1, 10, 12),
  days: {
    "2025-12-30": 5400, "2026-03-01": 7200, "2026-03-02": 3600.5, "2026-03-03": 4000, "2026-11-30": 1800,
    "2026-12-01": 45, "2026-12-13": 2700, "2026-12-14": 3600, "2026-12-18": 6100.25, "2026-12-19": 5000, "2026-12-20": 900,
  },
  hours: { 20: 12000, 21: 24000.75, 23: 3000 },
  titles: {
    tt1160419: { n: "Dune", type: "movie", p: "https://p.example/dune.jpg", s: 15300, y: { 2025: 5400, 2026: 9900 }, last: Date.UTC(2026, 11, 19, 12) },
    tt0386676: { n: "The Office <US>", type: "series", p: "http://p.example/office.jpg", s: 11100.5, y: { 2026: 11100.5 }, last: Date.UTC(2026, 11, 20, 12) },
    "kitsu:1": { n: "", type: "series", p: "", s: 600, y: { 2026: 600 }, last: Date.UTC(2026, 2, 3, 12) },
    tt0111161: { n: "Only last year", type: "movie", p: "", s: 100, y: { 2025: 100 }, last: Date.UTC(2025, 11, 30, 12) },
  },
  genres: { "Sci-Fi": { 2025: 5400, 2026: 9900 }, Comedy: { 2026: 11100.5 }, Drama: { 2025: 100 } },
};
const THEIRS = {
  v: 1,
  since: Date.UTC(2026, 0, 15, 12),
  at: Date.UTC(2026, 11, 20, 12),
  days: { "2026-12-17": 3000, "2026-12-20": 1200 },
  hours: { 9: 3000, 21: 1200 },
  titles: {
    tt0386676: { n: "The Office", type: "series", p: "https://p.example/office.jpg", s: 1200, y: { 2026: 1200 }, last: Date.UTC(2026, 11, 20, 13) },
    tt5180504: { n: "The Witcher", type: "series", p: "https://p.example/witcher.jpg", s: 3000, y: { 2026: 3000 }, last: Date.UTC(2026, 11, 17, 12) },
  },
  genres: { Comedy: { 2026: 1200 }, Fantasy: { 2026: 3000 } },
};
const LIBRARY = [
  { _id: "tt1160419", type: "movie", state: { lastWatched: "2026-12-19T12:00:00Z" } },
  { _id: "tt0386676", type: "series", state: { lastWatched: "2026-12-20T12:00:00Z" } },
  { _id: "tt5180504", type: "series", state: { lastWatched: "2026-12-17T12:00:00Z" } },
  { _id: "tt0068646", type: "movie", state: {} },
];

function device({ watchStats = true, tv = false, profiles = 2, recorded = true } = {}) {
  const FakeDate = clock();
  const copy = (o) => JSON.parse(JSON.stringify(o));
  const data = { statsDevice: { t: 1, v: "aaaaaaaaaa" } };
  if (recorded) {
    data["stats:main"] = { t: 5, v: copy(MINE) };
    data["statsShare:main_aaaaaaaaaa"] = { t: 5, v: { ...copy(THEIRS), at: 5 } }; // (this device's own copy: never counted twice)
    data["statsShare:main_bbbbbbbbbb"] = { t: 5, v: copy(THEIRS) };
    data["statsShare:other_bbbbbbbbbb"] = { t: 5, v: copy(THEIRS) }; // (another profile's: never counted)
  }
  const drawn = [];
  const canvas = () => {
    const gradient = { addColorStop: (at, colour) => drawn.push(["stop", at, colour]) };
    const g = {
      globalAlpha: 1,
      fillRect: (...a) => drawn.push(["rect", ...a, typeof g.fillStyle === "string" ? g.fillStyle : "glow", g.globalAlpha]),
      createRadialGradient: (...a) => { drawn.push(["glow", ...a]); return gradient; },
      measureText: (s) => ({ width: s.length * 20 }),
      fillText: (s, x, y) => drawn.push(["text", s, x, y, g.font, g.fillStyle]),
    };
    return {
      getContext: () => g,
      toDataURL(type) { drawn.push(["picture", this.width, this.height, type]); return "data:image/png;base64,AA"; },
    };
  };
  const ctx = {
    settings: { watchStats }, IN_TV: tv, Date: FakeDate,
    store: {
      data,
      get: (k, fallback) => (data[k] && data[k].v !== undefined ? data[k].v : fallback),
      set: (k, v) => { data[k] = { t: FakeDate.now(), v }; },
    },
    viewers: {
      key: (s) => `${s}:main`,
      current: () => ({ id: "main", name: "Sam & Co" }),
      list: () => ({ list: Array.from({ length: profiles }, (_, i) => ({ id: `v${i}` })) }),
    },
    accountSession: { onAccountSwitch() {} },
    dayKey: (d) => dayKey(d || new FakeDate()),
    deviceClock: { wall: (d) => ({ h: d.getHours() }) },
    stremioLibrary: () => LIBRARY,
    esc: (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"),
    document: {
      documentElement: {}, querySelector: () => null,
      createElement: (tag) => (tag === "canvas" ? canvas() : { click() { drawn.push(["save", this.download, this.href]); } }),
    },
    getComputedStyle: () => ({ getPropertyValue: () => " #12ab34 " }),
    location: { hash: "#/" }, performance, crypto: globalThis.crypto, TextEncoder,
    setTimeout: () => 0, clearTimeout() {},
  };
  const { stats, statsPanel, phone } = vm.runInNewContext(
    `${read("vera/stats/legacy.js")}\n${read("vera/stats/desktop.js")}\n` +
    `({ stats, statsPanel, phone: {\n${read("vera/stats/phone-bridge.js")}\n} })`, ctx);
  stats.load();
  return { stats, statsPanel, phone, drawn };
}

// (a bar's day is a moment in the machine's time zone: pinned as the day it stands for)
const summary = (s) => ({ ...s, bars: [...s.bars].map((b) => ({ ...b, day: dayKey(b.day) })) });

const answers = {
  "phone.stats()": () => device().phone.stats(),
  "phone.stats({ v: 1 })": () => device().phone.stats({ v: 1, weekStart: 0 }),
  "phone.stats({ v: 2 })": () => device().phone.stats({ v: 2, weekStart: 0 }),
  "phone.stats() off": () => device({ watchStats: false }).phone.stats(),
  "phone.stats({ v: 2 }) off": () => device({ watchStats: false }).phone.stats({ v: 2, weekStart: 0 }),
  "stats.summary()": () => summary(device().stats.summary()),
  "stats.summary({ weekStart: 0 })": () => summary(device().stats.summary({ weekStart: 0 })),
  "stats.summary() nothing recorded": () => summary(device({ recorded: false }).stats.summary()),
  "stats.all()": () => device().stats.all(),
  "panel on Windows": () => device().statsPanel.html().split("\n"),
  "panel on TV": () => device({ tv: true, profiles: 1 }).statsPanel.html().split("\n"),
  saveYear: () => { const d = device(); d.statsPanel.saveYear(); return d.drawn; },
};

describe("the stats answers the apps read today", { skip }, () => {
  const pinned = skip ? {} : JSON.parse(read("vera/test/fixtures/stats-legacy-shapes.json"));
  for (const [name, answer] of Object.entries(answers)) {
    test(name, () => assert.equal(JSON.stringify(answer(), null, 1), JSON.stringify(pinned[name], null, 1)));
  }
  test("every pinned answer is checked", () => assert.deepEqual(Object.keys(pinned), Object.keys(answers)));
});
