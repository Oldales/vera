import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import vm from 'node:vm';
import { test } from 'node:test';
import { repoRoot } from "../repo.mjs";

// Your stats' figures (stats.summary and the phone app's phone.stats): the year the sections cover, the week's
// first day, titles watched, and time counted while a title is still being looked up
const source = repoRoot ? readFileSync(join(repoRoot, 'dxbi.plugin.js'), 'utf8') : '';
const skip = !repoRoot;

// A Date whose "now" is fixed (new Date() and Date.now()); dates built from parts are real ones
function clock(nowIso) {
  const RealDate = Date;
  const fixed = new RealDate(nowIso).getTime();
  return class FakeDate extends RealDate {
    constructor(...args) { if (args.length === 0) super(fixed); else super(...args); }
    static now() { return fixed; }
  };
}

const key = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

// One device at a given moment: the plugin's stats object over a store of its own
function device(nowIso, { getState, watchStats = true } = {}) {
  const FakeDate = clock(nowIso);
  const data = {};
  const store = {
    data,
    get: (k, fallback) => (data[k] && data[k].v !== undefined ? data[k].v : fallback),
    set: (k, v) => { data[k] = { t: FakeDate.now(), v }; },
  };
  const location = { hash: '#/player/a' };
  const settings = { watchStats };
  const ctx = {
    store, settings, setTimeout: (f, ms) => setTimeout(f, Math.min(ms, 5)), clearTimeout, crypto: globalThis.crypto,
    JSON, Date: FakeDate, Math, Object, Number, String, Array, Uint8Array, TextEncoder, Promise, Set,
    viewers: { key: (s) => `${s}:main`, current: () => ({ id: 'main' }) },
    dayKey: (d) => key(d || new FakeDate()),
    deviceClock: { wall: (d) => ({ h: d.getHours() }) },
    stremioLibrary: () => [],
    document: { querySelector: () => null }, location, performance,
    core: () => ({ getState }),
  };
  const a = source.indexOf('  const stats = {');
  const b = source.indexOf('\n  };\n', a);
  assert.ok(a >= 0 && b > a, 'the stats are in the plugin');
  const stats = vm.runInNewContext(source.slice(a, b + 5) + '\nstats', ctx);
  stats.load();
  // the phone app's phone.stats, over this device's stats
  const p = source.indexOf('      stats(opts) {');
  const q = source.indexOf('\n      },\n', p);
  assert.ok(p >= 0 && q > p, 'phone.stats is in the plugin');
  ctx.stats = stats;
  const phone = vm.runInNewContext(`({\n${source.slice(p, q + 9)}\n})`, ctx);
  return { stats, phone, ctx, location, settings };
}

const dune = { id: 'tt1160419', type: 'movie', name: 'Dune', poster: 'https://p/d.jpg', genres: ['Sci-Fi'] };
const office = { id: 'tt0386676', type: 'series', name: 'The Office', poster: 'https://p/o.jpg', genres: ['Comedy'] };

function year2026(stats) {
  const d = stats.data;
  for (let i = 0; i < 300; i++) d.days[key(new Date(2026, 0, 1 + i))] = 3600;
  d.hours[21] = 300 * 3600;
  d.titles[dune.id] = { n: 'Dune', type: 'movie', p: dune.poster, s: 200 * 3600, y: { 2026: 200 * 3600 } };
  d.titles[office.id] = { n: 'The Office', type: 'series', p: office.poster, s: 100 * 3600, y: { 2026: 100 * 3600 } };
  d.genres['Sci-Fi'] = { 2026: 200 * 3600 };
  d.genres.Comedy = { 2026: 100 * 3600 };
}

test('on January 1 the sections still show last year, not an empty page', { skip }, () => {
  const { stats } = device('2027-01-01T10:00:00');
  year2026(stats);
  const s = stats.summary();
  assert.equal(s.year, '2026');
  assert.equal(s.thisYear, '2027');
  assert.deepEqual([...s.top.map((t) => t.id)], [dune.id, office.id]);
  assert.deepEqual([...s.genres.map(([g]) => g)], ['Sci-Fi', 'Comedy']);
  assert.ok(s.dayPeak, 'a busiest day');
  assert.deepEqual({ ...s.watched }, { movies: 1, series: 1, all: 2 });
  // the year tile is this year's time
  assert.equal(s.tiles[3][0], '2027');
  assert.equal(s.tiles[3][1], 0);
});

test('from January 15 the sections are the new year\'s', { skip }, () => {
  const { stats } = device('2027-01-15T10:00:00');
  year2026(stats);
  const s = stats.summary();
  assert.equal(s.year, '2027');
  assert.equal(s.top.length, 0);
  assert.equal(s.watched.all, 0);
});

test('early January with nothing from last year shows this year', { skip }, () => {
  const { stats } = device('2027-01-03T10:00:00');
  stats.data.titles[dune.id] = { n: 'Dune', type: 'movie', p: dune.poster, s: 3600, y: { 2027: 3600 } };
  const s = stats.summary();
  assert.equal(s.year, '2027');
  assert.deepEqual([...s.top.map((t) => t.id)], [dune.id]);
});

test('the week starts on the day given, Monday when none is', { skip }, () => {
  // Sunday December 20 2026: 1 h each on Mon 14 … Sun 20
  const { stats } = device('2026-12-20T20:00:00');
  for (let day = 14; day <= 20; day++) stats.data.days[key(new Date(2026, 11, day))] = 3600;
  const week = (opts) => stats.summary(opts).tiles[1][1] / 3600;
  assert.equal(week(), 7);
  assert.equal(week({ weekStart: 1 }), 7);
  assert.equal(week({ weekStart: 0 }), 1); // a Sunday-start week began today
  assert.equal(week({ weekStart: 6 }), 2); // Saturday and Sunday
  assert.equal(week({ weekStart: 9 }), 7); // (out of range: Monday)
});

test('time counted while the title is looked up goes to it once it is known', { skip }, async () => {
  let ready = false;
  const getState = async () => (ready ? { selected: { metaRequest: { path: { id: dune.id, type: 'movie' } } }, metaItem: { type: 'Ready', content: { name: 'Dune', poster: dune.poster, genres: dune.genres } } } : null);
  const { stats } = device('2026-12-16T21:00:00', { getState });
  stats.played(5); // starts the lookup
  stats.played(5);
  assert.equal(stats.data.titles[dune.id], undefined, 'not known yet');
  ready = true;
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(stats.media && stats.media.id, dune.id);
  stats.played(5);
  assert.equal(stats.data.days['2026-12-16'], 15);
  assert.equal(stats.data.titles[dune.id].s, 15);
  assert.equal(stats.data.titles[dune.id].y['2026'], 15);
  assert.equal(stats.data.genres['Sci-Fi']['2026'], 15);
});

test('time from a title left before it was known goes to no other title', { skip }, async () => {
  let id = null;
  const getState = async () => (id ? { selected: { metaRequest: { path: { id, type: 'movie' } } }, metaItem: { type: 'Ready', content: { name: id, genres: [] } } } : null);
  const { stats, location } = device('2026-12-16T21:00:00', { getState });
  stats.played(5); // title A, never known
  location.hash = '#/player/b';
  id = 'tt-b';
  stats.played(4); // title B
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(stats.data.days['2026-12-16'], 9);
  assert.equal(stats.data.titles['tt-b'].s, 4);
});

test('phone.stats: off is { off: true } for the Android app and null for the iPhone app', { skip }, () => {
  const { phone, settings } = device('2026-12-16T21:00:00', { watchStats: false });
  assert.deepEqual(JSON.parse(JSON.stringify(phone.stats({ v: 2, weekStart: 0 }))), { off: true });
  assert.equal(phone.stats(), null);
  settings.watchStats = true;
  assert.equal(phone.stats({ v: 2 }).off, undefined);
});

test('phone.stats: the year tile says This year, and titles watched come from the stats', { skip }, () => {
  const { stats, phone } = device('2027-01-02T10:00:00');
  year2026(stats);
  const x = phone.stats({ v: 2, weekStart: 0 });
  assert.equal(x.year, '2026');
  assert.deepEqual([...x.tiles.map((t) => t.label)], ['Today', 'This week', 'This month', 'This year']);
  assert.deepEqual({ ...x.watched }, { movies: 1, series: 1, all: 2 });
  assert.deepEqual([...x.top.map((t) => t.id)], [dune.id, office.id]);
});
